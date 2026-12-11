import { NextResponse } from "next/server";
import * as shop from "@/lib/shop";
import type { Cart } from "@/lib/shop";
import { witness } from "@/lib/witness";

/**
 * Regular (non-agent) shop actions from the UI buttons. They are wrapped by
 * BugWitness too (caller "app"), so if a click fails and the user later
 * complains to the assistant, the evidence is already in the session trace.
 */
export async function POST(req: Request) {
  const { action, args = {}, cart, witnessState } = (await req.json()) as {
    action: string;
    args?: Record<string, unknown>;
    cart: Cart;
    witnessState?: string;
  };
  const session = witness.session({ state: witnessState });

  const actions = session.wrapTools(
    {
      add_to_cart: async (a: { productId: string; quantity?: number }) => {
        const next = shop.addToCart(cart, a.productId, a.quantity ?? 1);
        return { cart: next, summary: shop.cartSummary(next) };
      },
      remove_from_cart: async (a: { productId: string }) => {
        const next = shop.removeFromCart(cart, a.productId);
        return { cart: next, summary: shop.cartSummary(next) };
      },
      apply_coupon: async (a: { code: string }) => {
        const r = shop.applyCoupon(cart, a.code);
        return r.error ? { error: r.error } : { cart: r.cart, summary: r.summary };
      },
      set_gift_wrap: async (a: { enabled: boolean }) => {
        const next = shop.setGiftWrap(cart, a.enabled);
        return { cart: next, summary: shop.cartSummary(next) };
      },
      checkout: async () => shop.checkout(cart),
    },
    "app",
  );

  const impl = (actions as Record<string, (a: unknown) => Promise<unknown>>)[action];
  if (!impl) return NextResponse.json({ error: `Unknown action ${action}` }, { status: 400 });

  try {
    const result = await impl(args);
    return NextResponse.json({ result, witnessState: session.exportState() });
  } catch (err) {
    console.error(`[demo] ${action} failed:`, (err as Error).message);
    // Like most real apps, the user only sees a generic error.
    return NextResponse.json(
      { error: "Something went wrong. Please try again.", witnessState: session.exportState() },
      { status: 500 },
    );
  }
}
