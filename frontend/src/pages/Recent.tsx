import { useEffect, useState } from 'preact/hooks';
import {
  Category,
  Food,
  RATINGS,
  Serving,
  ServingPatch,
  api,
  foodEmoji,
  localInputValue,
  ratingMeta,
} from '../api';
import { MealFoodPicker } from '../components/MealFoodPicker';

interface Props {
  /** Bumped by App after any mutation (try, undo, delete) so the feed reloads. */
  tick: number;
  foods: Food[];
  categories: Category[];
  onOpenFood: (foodId: number) => void;
  onOpenMeal: (mealId: number) => void;
  onSaveServing: (serving: Serving, patch: ServingPatch) => Promise<boolean>;
  onDeleteServing: (serving: Serving) => void;
  /** Creating a missing product from inside the serving editor. */
  onCreateFood: (input: { name: string; category: string }) => Promise<Food>;
}

const PAGE_SIZE = 50;

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (day === today) return 'Dzisiaj';
  if (day === today - 86400000) return 'Wczoraj';
  const label = d.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const rest = n % 10;
  const tens = n % 100;
  if (rest >= 2 && rest <= 4 && (tens < 12 || tens > 14)) return few;
  return many;
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
}

function titleOf(s: Serving): string {
  return (s.kind === 'meal' ? s.meal_name : s.food_name) || '—';
}

function iconOf(s: Serving, cats: Category[]): string {
  if (s.kind === 'meal') return s.meal_emoji || '🍲';
  return s.food_emoji || foodEmoji(s.food_name ?? '', s.category ?? '', cats);
}

/** Products a serving recorded, plus the meals it was made of. */
function productCount(s: Serving): number {
  return s.kind === 'meal' ? Math.max(s.products.length + (s.extras?.length ?? 0), 1) : 1;
}

interface Draft {
  rating: number;
  note: string;
  when: string;
  items: number[];
  extras: number[];
}

export function RecentPage({
  tick,
  foods,
  categories,
  onOpenFood,
  onOpenMeal,
  onSaveServing,
  onDeleteServing,
  onCreateFood,
}: Props) {
  const [entries, setEntries] = useState<Serving[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');
  // Row identity must include the kind: a queued meal and a queued product can
  // share a synthetic negative id.
  const keyOf = (s: Serving) => `${s.kind}-${s.log_id}`;
  const [open, setOpen] = useState<string[]>([]);
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({ rating: 3, note: '', when: '', items: [], extras: [] });
  const [editError, setEditError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .feed(PAGE_SIZE)
      .then((rows) => {
        if (!alive) return;
        setEntries(rows);
        setHasMore(rows.length === PAGE_SIZE);
        setError('');
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Nie udało się pobrać historii');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [tick]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const rows = await api.feed(PAGE_SIZE, entries.length);
      setHasMore(rows.length === PAGE_SIZE);
      // A serving added while paging could shift the offset; drop duplicates.
      setEntries((prev) => {
        const seen = new Set(prev.map((e) => `${e.kind}-${e.log_id}`));
        return [...prev, ...rows.filter((e) => !seen.has(`${e.kind}-${e.log_id}`))];
      });
    } catch {
      /* keep what is already shown */
    } finally {
      setLoadingMore(false);
    }
  }

  function toggle(s: Serving) {
    const key = keyOf(s);
    setEditId(null);
    setOpen((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  function startEdit(s: Serving) {
    setEditId(keyOf(s));
    setEditError('');
    setDraft({
      rating: s.rating,
      note: s.note,
      when: localInputValue(new Date(s.tried_at)),
      items: s.products.map((p) => p.food_id),
      extras: (s.extras ?? []).map((p) => p.food_id),
    });
  }

  async function save(s: Serving) {
    setBusy(true);
    setEditError('');
    const when = new Date(draft.when);
    const patch: ServingPatch = {
      rating: draft.rating,
      note: draft.note,
      tried_at: Number.isNaN(when.getTime()) ? s.tried_at : when.toISOString(),
      ...(s.kind === 'meal' ? { items: draft.items, extras: draft.extras } : {}),
    };
    try {
      const ok = await onSaveServing(s, patch);
      if (ok) {
        setEditId(null);
        setOpen((prev) => prev.filter((k) => k !== keyOf(s)));
      }
    } catch (err: unknown) {
      setEditError(err instanceof Error ? err.message : 'Nie udało się zapisać');
    } finally {
      setBusy(false);
    }
  }

  const groups: [string, Serving[]][] = [];
  for (const e of entries) {
    const d = new Date(e.tried_at);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const last = groups[groups.length - 1];
    if (last && last[0] === key) last[1].push(e);
    else groups.push([key, [e]]);
  }

  return (
    <div class="page">
      <h2 class="page-title">🕒 Ostatnie</h2>
      <p class="page-subtitle">
        Posiłki po kolei: jedno danie = jedna linia, a pod nią produkty, które się w nim policzyły.
        Tapnij linię, żeby rozwinąć; ✏️ poprawia skład, godzinę i ocenę zapisanego posiłku.
      </p>

      {loading && <p class="muted">Ładowanie…</p>}

      {!loading && error && <p class="form-error">{error}</p>}

      {!loading && !error && entries.length === 0 && (
        <div class="empty-state">
          <div class="empty-emoji">🍽️</div>
          <p>
            Jeszcze nie ma posiłków. Tapnij <b>+1</b> po każdym podaniu jedzenia, a tutaj pojawi się
            cała historia — z osią dnia, oceną i notatką.
          </p>
        </div>
      )}

      {groups.map(([key, rows]) => {
        const products = rows.reduce((sum, s) => sum + productCount(s), 0);
        return (
          <section class="recent-day" key={key}>
            <h3 class="recent-day-title">
              {dayLabel(rows[0].tried_at)}
              <span class="recent-day-count">
                {rows.length} {plural(rows.length, 'posiłek', 'posiłki', 'posiłków')} ·{' '}
                {products} {plural(products, 'produkt', 'produkty', 'produktów')}
              </span>
            </h3>
            <div class="recent-list">
              {rows.map((s) => {
                const isOpen = open.includes(keyOf(s));
                const isEditing = editId === keyOf(s);
                const meta = ratingMeta(s.rating);
                const extras = s.extras ?? [];
                const counts = `${s.products.length} ${plural(s.products.length, 'produkt', 'produkty', 'produktów')}${
                  s.sub_meals.length > 0
                    ? ` · ${s.sub_meals.length} ${plural(s.sub_meals.length, 'danie-składnik', 'dania-składniki', 'dań-składników')}`
                    : ''
                }`;
                // One line under the name: the note when there is one (that is
                // the parent's own words), otherwise what the serving counted.
                const subtitle = s.note
                  ? `📝 ${s.note}`
                  : s.kind === 'meal'
                  ? counts
                  : meta.label.toLowerCase();
                return (
                  <div class={isOpen ? 'serving serving-open' : 'serving'} key={`${s.kind}-${s.log_id}`}>
                    <button
                      class="serving-head"
                      onClick={() => toggle(s)}
                      aria-expanded={isOpen}
                      title={isOpen ? 'Zwiń' : 'Rozwiń skład'}
                    >
                      <span class="serving-icon" aria-hidden="true">{iconOf(s, categories)}</span>
                      <span class="serving-main">
                        <span class="serving-name">{titleOf(s)}</span>
                        <span class="serving-sub">
                          {s.pending && <span class="log-pending">⏳ czeka na wysłanie · </span>}
                          {subtitle}
                        </span>
                      </span>
                      <span class="serving-right">
                        {extras.length > 0 && (
                          <span class="serving-extra-badge" title="podane z (dodatki)">
                            🍯 {extras.length}
                          </span>
                        )}
                        <span class="serving-rating" title={meta.label}>{meta.emoji}</span>
                        <span class="serving-time">{timeOf(s.tried_at)}</span>
                        <span class="serving-chevron" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                      </span>
                    </button>

                    {isOpen && (
                      <div class="serving-detail">
                        {s.pending && (
                          <p class="offline-hint">
                            ⏳ Ten posiłek czeka na internet — po wysłaniu będzie można go poprawić.
                          </p>
                        )}

                        {s.products.length > 0 && (
                          <div class="serving-products">
                            {s.products.map((p) => (
                              <button
                                class="serving-product"
                                key={p.food_id}
                                onClick={() => onOpenFood(p.food_id)}
                                title={`Otwórz ${p.name}`}
                              >
                                <span class="serving-product-emoji">
                                  {p.emoji || foodEmoji(p.name, p.category, categories)}
                                </span>
                                <span class="serving-product-name">{p.name}</span>
                                <span class="serving-product-go">›</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {s.sub_meals.length > 0 && (
                          <div class="serving-products">
                            {s.sub_meals.map((sm) => (
                              <button
                                class="serving-product serving-product-sub"
                                key={sm.meal_id}
                                onClick={() => onOpenMeal(sm.meal_id)}
                                title={`Otwórz danie ${sm.name}`}
                              >
                                <span class="serving-product-emoji">{sm.emoji || '🍲'}</span>
                                <span class="serving-product-name">{sm.name}</span>
                                <span class="meal-sub-badge">danie</span>
                                <span class="serving-product-go">›</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {s.products.length === 0 && s.sub_meals.length === 0 && extras.length === 0 && (
                          <p class="muted">Ten posiłek nie ma zapisanych produktów.</p>
                        )}

                        {extras.length > 0 && (
                          <div class="serving-extras">
                            <span class="serving-extras-label">🍯 Podane z:</span>
                            <div class="serving-products">
                              {extras.map((p) => (
                                <button
                                  class="serving-product serving-product-extra"
                                  key={`extra-${p.food_id}`}
                                  onClick={() => onOpenFood(p.food_id)}
                                  title={`Otwórz ${p.name}`}
                                >
                                  <span class="serving-product-emoji">
                                    {p.emoji || foodEmoji(p.name, p.category, categories)}
                                  </span>
                                  <span class="serving-product-name">{p.name}</span>
                                  <span class="serving-extra-tag">dodatek</span>
                                  <span class="serving-product-go">›</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {!isEditing && (
                          <div class="serving-actions">
                            {!s.pending && (
                              <button class="btn-primary btn-sm" onClick={() => startEdit(s)}>
                                ✏️ Popraw posiłek
                              </button>
                            )}
                            {s.kind === 'meal' ? (
                              <button class="btn-ghost btn-sm" onClick={() => onOpenMeal(s.meal_id ?? 0)}>
                                🍲 Otwórz danie ›
                              </button>
                            ) : (
                              <button class="btn-ghost btn-sm" onClick={() => onOpenFood(s.food_id ?? 0)}>
                                🍽️ Otwórz produkt ›
                              </button>
                            )}
                          </div>
                        )}

                        {isEditing && (
                          <div class="serving-edit">
                            <div class="rating-grid rating-grid-sm">
                              {RATINGS.map((r) => (
                                <button
                                  key={r.v}
                                  type="button"
                                  class={draft.rating === r.v ? 'rating-option rating-option-sm active' : 'rating-option rating-option-sm'}
                                  onClick={() => setDraft({ ...draft, rating: r.v })}
                                  title={r.label}
                                >
                                  <span class="rating-emoji">{r.emoji}</span>
                                </button>
                              ))}
                            </div>
                            <div class="log-edit-row">
                              <input
                                class="input"
                                value={draft.note}
                                onInput={(e) => setDraft({ ...draft, note: (e.target as HTMLInputElement).value })}
                                placeholder="notatka — jak podane, co zostało…"
                                aria-label="notatka posiłku"
                              />
                            </div>
                            <div class="log-edit-row">
                              <input
                                class="input"
                                type="datetime-local"
                                value={draft.when}
                                max={localInputValue(new Date())}
                                onInput={(e) => setDraft({ ...draft, when: (e.target as HTMLInputElement).value })}
                                aria-label="kiedy było jedzone"
                              />
                            </div>

                            {s.kind === 'meal' && (
                              <>
                                <div class="serving-edit-items">
                                  <span class="field-label">Produkty tego posiłku</span>
                                  <MealFoodPicker
                                    foods={foods}
                                    categories={categories}
                                    selected={draft.items}
                                    onChange={(items) =>
                                      setDraft({
                                        ...draft,
                                        items,
                                        extras: draft.extras.filter((id) => !items.includes(id)),
                                      })
                                    }
                                    onCreateFood={onCreateFood}
                                  />
                                  <p class="cat-hint">
                                    Zmiana tutaj koryguje <b>ten jeden posiłek</b> (np. „zapomniałam o
                                    kaszce”) — przepis dania zostaje bez zmian.
                                  </p>
                                </div>

                                <div class="serving-edit-items">
                                  <span class="field-label">🍯 Podane z czymś jeszcze (dodatki)</span>
                                  <MealFoodPicker
                                    foods={foods}
                                    categories={categories}
                                    selected={draft.extras}
                                    onChange={(extras) =>
                                      setDraft({
                                        ...draft,
                                        extras,
                                        items: draft.items.filter((id) => !extras.includes(id)),
                                      })
                                    }
                                    onCreateFood={onCreateFood}
                                  />
                                  <p class="cat-hint">
                                    Dodatek dostaje próbę tylko w tym jednym posiłku — nie wchodzi do
                                    przepisu dania i nie tworzy nowej kombinacji.
                                  </p>
                                </div>
                              </>
                            )}

                            {editError && <div class="form-error">{editError}</div>}
                            <div class="log-edit-actions">
                              <button class="btn-primary" onClick={() => save(s)} disabled={busy || (s.kind === 'meal' && draft.items.length === 0 && draft.extras.length === 0)}>
                                {busy ? 'Zapisywanie…' : 'Zapisz'}
                              </button>
                              <button class="btn-ghost" onClick={() => setEditId(null)}>
                                Anuluj
                              </button>
                              <button class="link-btn serving-del" onClick={() => onDeleteServing(s)}>
                                Usuń ten {s.kind === 'meal' ? 'posiłek' : 'wpis'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {!loading && hasMore && entries.length > 0 && (
        <button class="btn-ghost recent-more" onClick={loadMore} disabled={loadingMore}>
          {loadingMore ? 'Ładowanie…' : 'Pokaż starsze'}
        </button>
      )}
    </div>
  );
}
