// EventBus.js — tiny pub/sub. The ONLY sanctioned channel from the sim to the
// visuals and UI. Sim emits; engine/world/ui subscribe. No Three imports.

export const Events = {
  DAY_START:        'day:start',        // { day, weather, forecast, news, location }
  PHASE:            'phase:change',     // { phase }
  OPEN:             'open',             // {} stand opens, sim begins running
  TIME:             'time',             // { timeOfDay, minutes, clock }
  CUSTOMER_SPAWN:   'customer:spawn',   // { id }
  CUSTOMER_SERVED:  'customer:served',  // { id, price, profit, recipeScore }
  CUSTOMER_REJECTED:'customer:rejected',// { id, reason }
  CUSTOMER_LEAVE:   'customer:leave',   // { id }
  SALE:             'sale',             // { price, profit } (audio + cash pop)
  CASH:             'cash:change',      // { cash, delta }
  INVENTORY:        'inventory:change', // { inv, pitcher }
  WEATHER:          'weather:change',   // { weather }  (visual sky/rain)
  PRICE:            'price:change',     // { price }    (chalkboard redraw)
  RECIPE:           'recipe:change',    // { recipe, recipeScore }
  REPUTATION:       'reputation:change',// { satisfaction, popularity }
  STOCKOUT:         'stockout',         // { what }
  DAY_END:          'day:end',          // { report }
  MILESTONE:        'milestone',        // { text }
  WIN:              'win',              // { netWorth, day }
  PURCHASE:         'purchase',         // { kind } ('restock'|'upgrade'|'relocate')
  DENIED:           'denied',           // { reason } ('cash'|'cap'|'owned')
  LOCATION:         'location:change',  // { location } — a LOCATIONS key string
};

export class EventBus {
  constructor() { this._handlers = new Map(); }

  on(type, fn) {
    if (!this._handlers.has(type)) this._handlers.set(type, new Set());
    this._handlers.get(type).add(fn);
    return () => this.off(type, fn);
  }

  off(type, fn) {
    const set = this._handlers.get(type);
    if (set) set.delete(fn);
  }

  emit(type, payload) {
    const set = this._handlers.get(type);
    if (!set) return;
    // copy so handlers may unsubscribe during dispatch
    for (const fn of [...set]) {
      try { fn(payload); }
      catch (err) { console.error(`[EventBus] handler for "${type}" threw:`, err); }
    }
  }
}
