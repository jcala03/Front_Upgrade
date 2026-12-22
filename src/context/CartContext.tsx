import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
} from "react";
import type { Product, ProductVariant } from "../types/product";
import type { ConfigurationContext } from "../types/productConfiguration";
import { addCartItem, changeCartQuantity, consumeCartLines, cartItemKey, cartItemPrice, type CartItem, type CartLineQuantity } from "../domain/cartLines";
import { trackCartChanges } from "../privacy/analytics";
export { cartItemKey, cartItemPrice, cartItemStock } from "../domain/cartLines";
export type { CartItem, CartLineQuantity } from "../domain/cartLines";

type CartContextValue = {
  items: CartItem[];
  totalItems: number;
  subtotal: number;
  addItem: (product: Product, quantity?: number, variant?: ProductVariant | null, context?: ConfigurationContext) => void;
  removeItem: (productId: number, variantId?: number | null, context?: ConfigurationContext) => void;
  updateQuantity: (productId: number, variantId: number | null, quantity: number, context?: ConfigurationContext) => void;
  clearCart: () => void;
  consumeLines: (lines: CartLineQuantity[]) => void;
};

const CART_KEY = "upgrade79_cart";

const CartContext = createContext<CartContextValue | undefined>(undefined);

const productHasVariants = (product: Product) =>
  Boolean(product.has_variants) ||
  Boolean(product.variants?.length) ||
  Number(product.variants_count ?? 0) > 0;

const parseCart = (rawCart: string | null): CartItem[] => {
  if (!rawCart) {
    return [];
  }

  try {
    const parsedCart = JSON.parse(rawCart) as CartItem[];

    if (!Array.isArray(parsedCart)) {
      return [];
    }

    return parsedCart
      .filter((item) => item?.product && Number.isInteger(item.quantity) && item.quantity > 0
        && (item.product.configuration?.required || !productHasVariants(item.product) || item.variant != null))
      .map((item) => ({ ...item, variant: item.variant ?? null }));
  } catch {
    return [];
  }
};

export const CartProvider = ({ children }: { children: ReactNode }) => {
  // The server renders an empty cart. Browser storage is shared by pages and tabs.
  const [items, setItems] = useState<CartItem[]>(() => {
    try {
      return typeof window === "undefined" ? [] : parseCart(window.localStorage.getItem(CART_KEY));
    } catch {
      return [];
    }
  });
  const currentCart = useRef(items);
  const analyticsPrevious = useRef(items);
  const analyticsUserAction = useRef(false);

  useEffect(() => {
    const syncCart = () => {
      try {
        const saved = window.localStorage.getItem(CART_KEY);
        const next = parseCart(saved);
        if (JSON.stringify(next) === JSON.stringify(currentCart.current)) return;
        analyticsUserAction.current = false;
        currentCart.current = next;
        setItems(next);
      } catch { /* Keep the current cart if storage is unavailable. */ }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === CART_KEY || event.key === null) syncCart();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") syncCart();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", syncCart);
    document.addEventListener("visibilitychange", onVisible);
    syncCart();
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", syncCart);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const commitCart = (update: (current: CartItem[]) => CartItem[], trackChange = true) => {
    let current = currentCart.current;
    try {
      current = parseCart(window.localStorage.getItem(CART_KEY));
    } catch { /* Use in-memory state when storage is unavailable. */ }
    const next = update(current);
    // Persist before navigation can suspend this page.
    try {
      window.localStorage.setItem(CART_KEY, JSON.stringify(next));
    } catch { /* The cart still works in the current page. */ }
    analyticsPrevious.current = current;
    analyticsUserAction.current = trackChange;
    currentCart.current = next;
    setItems(next);
  };

  useEffect(() => {
    // An unavailable/blocked analytics transport must not interrupt commerce.
    if (analyticsUserAction.current) { try { trackCartChanges(analyticsPrevious.current, items); } catch { /* No commercial effect. */ } }
    analyticsPrevious.current = items;
    analyticsUserAction.current = false;
  }, [items]);

  const addItem = (product: Product, quantity = 1, variant: ProductVariant | null = null, context?: ConfigurationContext) => {
    commitCart(current => addCartItem(current, product, quantity, variant, context));
  };

  const removeItem = (productId: number, variantId: number | null = null, context?: ConfigurationContext) => {
    const key = cartItemKey(productId, variantId, context);
    commitCart(current => current.filter(item =>
      cartItemKey(item.product.id, item.variant?.id, item.configuration_context) !== key));
  };

  const updateQuantity = (productId: number, variantId: number | null, quantity: number, context?: ConfigurationContext) => {
    commitCart(current => changeCartQuantity(current, productId, variantId, quantity, context));
  };

  const clearCart = () => commitCart(() => []);

  const consumeLines = (lines: CartLineQuantity[]) => {
    // Paid-order reconciliation is not a customer removing an item.
    commitCart(current => consumeCartLines(current, lines), false);
  };

  const totalItems = useMemo(() => {
    return items.reduce((total: number, item: CartItem) => {
      return total + item.quantity;
    }, 0);
  }, [items]);

  const subtotal = useMemo(() => {
    return items.reduce((total: number, item: CartItem) => {
      return total + cartItemPrice(item) * item.quantity;
    }, 0);
  }, [items]);

  const value = useMemo<CartContextValue>(
    () => ({
      items,
      totalItems,
      subtotal,
      addItem,
      removeItem,
      updateQuantity,
      clearCart,
      consumeLines,
    }),
    [items, totalItems, subtotal]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
};

export const useCart = (): CartContextValue => {
  const context = useContext(CartContext);

  if (!context) {
    throw new Error("useCart debe usarse dentro de CartProvider.");
  }

  return context;
};
