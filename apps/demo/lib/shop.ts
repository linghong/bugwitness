/**
 * Pinecone Supply Co. — a tiny fictional outdoor store.
 *
 * ⚠️ This file contains INTENTIONAL bugs for the BugWitness demo:
 *   BUG 1 (crash):  checkout() with gift wrap enabled throws a TypeError
 *                   (looks up the add-on by the wrong key).
 *   BUG 2 (silent): applyCoupon() ADDS the discount instead of subtracting it,
 *                   so WINTER10 makes the total go UP. Nothing throws — only an
 *                   attentive agent notices.
 *   BUG 3 (data):   the "Trail Socks (3-pack)" has no price in the catalog,
 *                   so its price shows up as null.
 */

export interface Product {
  id: string;
  name: string;
  price: number | null;
  category: string;
  emoji: string;
  description: string;
}

export interface CartItem {
  productId: string;
  quantity: number;
}

export interface Cart {
  items: CartItem[];
  coupon?: string | null;
  giftWrap?: boolean;
}

export const CATALOG: Product[] = [
  { id: "tent-2p", name: "Ridgeline 2-Person Tent", price: 249, category: "camping", emoji: "⛺", description: "Lightweight 3-season tent, 2.1 kg." },
  { id: "bag-20f", name: "Ember 20°F Sleeping Bag", price: 129, category: "camping", emoji: "🛌", description: "Synthetic fill, packs to 6 L." },
  { id: "pack-45", name: "Summit 45L Backpack", price: 159, category: "hiking", emoji: "🎒", description: "Ventilated back panel, rain cover included." },
  { id: "boots-m", name: "Granite Hiking Boots", price: 189, category: "hiking", emoji: "🥾", description: "Waterproof leather, Vibram sole." },
  { id: "stove", name: "Flicker Camp Stove", price: 49, category: "camping", emoji: "🔥", description: "Boils 1 L in 3.5 minutes." },
  { id: "lamp", name: "Glow Headlamp", price: 35, category: "hiking", emoji: "🔦", description: "400 lumens, USB-C rechargeable." },
  // BUG 3: price missing from the catalog import
  { id: "socks-3", name: "Trail Socks (3-pack)", price: null, category: "hiking", emoji: "🧦", description: "Merino wool blend." },
];

const COUPONS: Record<string, number> = { WINTER10: 0.1, HIKE20: 0.2 };

const ADD_ONS = { gift_wrap: { label: "Gift wrap", price: 6 } } as Record<string, { label: string; price: number }>;

export function findProduct(id: string) {
  return CATALOG.find((p) => p.id === id);
}

export function searchProducts(query: string) {
  const q = query.toLowerCase().trim();
  const hits = CATALOG.filter((p) => !q || `${p.name} ${p.category} ${p.description}`.toLowerCase().includes(q));
  return hits.map(({ id, name, price, category, description }) => ({ id, name, price, category, description }));
}

export function addToCart(cart: Cart, productId: string, quantity = 1): Cart {
  if (!findProduct(productId)) throw new Error(`Unknown product: ${productId}`);
  const items = cart.items.map((i) => ({ ...i }));
  const line = items.find((i) => i.productId === productId);
  if (line) line.quantity += quantity;
  else items.push({ productId, quantity });
  return { ...cart, items };
}

export function removeFromCart(cart: Cart, productId: string): Cart {
  return { ...cart, items: cart.items.filter((i) => i.productId !== productId) };
}

export function setGiftWrap(cart: Cart, enabled: boolean): Cart {
  return { ...cart, giftWrap: enabled };
}

const giftWrapCost = (cart: Cart) => (cart.giftWrap ? ADD_ONS["gift_wrap"]!.price : 0);

const round = (n: number) => Math.round(n * 100) / 100;

export function cartSummary(cart: Cart) {
  const lines = cart.items.map((i) => {
    const p = findProduct(i.productId)!;
    return { productId: i.productId, name: p.name, unitPrice: p.price, quantity: i.quantity, lineTotal: round((p.price ?? 0) * i.quantity) };
  });
  const subtotal = round(lines.reduce((s, l) => s + l.lineTotal, 0));
  const rate = cart.coupon ? COUPONS[cart.coupon] ?? 0 : 0;
  const discount = round(subtotal * rate);
  const giftWrapPrice = cart.giftWrap ? ADD_ONS["gift_wrap"]!.price : 0;
  // BUG 2: should be `subtotal - discount`
  const total = round(subtotal + discount + giftWrapPrice);
  return {
    lines,
    subtotal,
    coupon: cart.coupon ?? null,
    discountPercent: rate * 100,
    discount,
    giftWrap: !!cart.giftWrap,
    total,
    currency: "USD",
  };
}

export function applyCoupon(cart: Cart, code: string) {
  const normalized = code.trim().toUpperCase();
  if (!(normalized in COUPONS)) return { cart, error: `Coupon ${normalized} is not valid.` };
  const next = { ...cart, coupon: normalized };
  return { cart: next, summary: cartSummary(next) };
}

export function checkout(cart: Cart) {
  if (!cart.items.length) return { error: "Cart is empty." };
  const summary = cartSummary(cart);
  let total = summary.total;
  if (cart.giftWrap) {
    // Re-validate the add-on price at checkout.
    // BUG 1: the add-on key is "gift_wrap", not "giftWrap" → TypeError
    total = total - giftWrapCost(cart) + ADD_ONS["giftWrap"]!.price;
  }
  return {
    orderId: `PSC-${Math.floor(100000 + Math.random() * 900000)}`,
    status: "confirmed",
    charged: round(total),
    currency: "USD",
    estimatedDelivery: "3-5 business days",
  };
}
