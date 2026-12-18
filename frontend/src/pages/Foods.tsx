import { useState } from 'preact/hooks';
import {
  Category,
  Food,
  Stats,
  STATUS_META,
  SortMode,
  categoryEmoji,
  categoryLabel,
  foodCategories,
  foodIcon,
  foodStatus,
  normalize,
  overdueBuckets,
  progressPct,
  ratingMeta,
  sortFoods,
  triedAgo,
} from '../api';
import { EmojiField } from '../components/EmojiField';

interface Props {
  foods: Food[];
  stats: Stats | null;
  categories: Category[];
  onOpenDetail: (id: number) => void;
  onPlus: (food: Food) => void;
  /** Plain "add a product" without recording a try. */
  onNew: () => void;
  /** Compose a meal ("zjadł gruszkę z bananem i jajkiem"). */
  onNewMeal: () => void;
  onRenameCategory: (id: number, name: string, emoji: string) => Promise<void>;
  onDeleteCategory: (id: number) => Promise<void>;
}

const SORT_KEY = 'rz_sort';
const COLLAPSED_KEY = 'rz_collapsed_cats';
const UNTRIED_KEY = 'rz_untried_open';

function FoodRow({ f, cats, showCat, showAge, onOpen, onPlus }: { f: Food; cats: Category[]; showCat: boolean; showAge?: boolean; onOpen: (id: number) => void; onPlus: (f: Food) => void }) {
  const st = foodStatus(f);
  const meta = STATUS_META[st];
  const fill = st === 'ok' ? 'progress-fill done' : st === 'revisit' ? 'progress-fill revisit' : 'progress-fill';

  return (
    <div class="food-row" onClick={() => onOpen(f.id)}>
      <div class="food-info">
        <div class="food-line">
          <span class="food-icon" aria-hidden="true">{foodIcon(f, cats)}</span>
          <span class="food-name">{f.name}</span>
          {f.last_rating > 0 && f.tries > 0 && (
            <span class="food-last-emoji" title="ostatnia próba">{ratingMeta(f.last_rating).emoji}</span>
          )}
          <span class={`status-badge ${meta.cls}`}>{meta.label}</span>
        </div>
        {showCat && (
          <div class="food-cat">
            {foodCategories(f).map((c) => `${categoryEmoji(c, cats)} ${categoryLabel(c)}`).join(' · ')}
          </div>
        )}
        {f.recent_ratings.length > 0 && (
          <div class="minki" aria-label="ostatnie oceny (od najstarszej)">
            {[...f.recent_ratings].reverse().slice(0, 5).map((r, i) => (
              <span class="minka" key={i}>{ratingMeta(r).emoji}</span>
            ))}
          </div>
        )}
        <div class="food-progress">
          <div class="progress-track">
            <div className={fill} style={{ width: `${progressPct(f.tries, f.target)}%` }} />
          </div>
          <span class="progress-label">
            {f.tries >= f.target ? '🎉 cel' : `${f.tries}/${f.target} prób`}
          </span>
        </div>
        {f.last_meal_name && <div class="food-meal-line">🍲 ostatnia próba z dania «{f.last_meal_name}»</div>}
        {showAge && f.last_tried_at && (
          <div class="food-age">🕒 ostatnia próba: {triedAgo(f.last_tried_at)}</div>
        )}
        {f.last_note && <div class="food-last-note">📝 {f.last_note}</div>}
      </div>
      <div class="food-actions">
        <button
          class="btn-plus"
          aria-label="dodaj próbę"
          onClick={(e) => {
            e.stopPropagation();
            onPlus(f);
          }}
        >
          <span class="btn-plus-plus">+1</span>
          <span class="btn-plus-sub">spróbował</span>
        </button>
      </div>
    </div>
  );
}

export function FoodsPage({ foods, stats, categories, onOpenDetail, onPlus, onNew, onNewMeal, onRenameCategory, onDeleteCategory }: Props) {
  const [sort, setSort] = useState<SortMode>(() => (localStorage.getItem(SORT_KEY) as SortMode) || 'priorytet');
  // Categories the parent folded away in the "Kategorie" view (persisted, so
  // the list keeps the shape they left it in).
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((c) => typeof c === 'string') : [];
    } catch {
      return [];
    }
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [untriedOpen, setUntriedOpen] = useState(() => localStorage.getItem(UNTRIED_KEY) === '1');
  const [draft, setDraft] = useState('');
  const [emojiDraft, setEmojiDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [catError, setCatError] = useState('');
  // Live filter over the whole list: matches the product name, and also the
  // dishes it is an ingredient of ("kasza" finds the product and the meals
  // that contain it).
  const [q, setQ] = useState('');

  function setCollapsedCats(next: string[]) {
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
  }

  function toggleCat(cat: string) {
    setCollapsedCats(collapsed.includes(cat) ? collapsed.filter((c) => c !== cat) : [...collapsed, cat]);
  }

  function changeSort(s: SortMode) {
    setSort(s);
    localStorage.setItem(SORT_KEY, s);
  }

  function toggleUntried() {
    const next = !untriedOpen;
    setUntriedOpen(next);
    localStorage.setItem(UNTRIED_KEY, next ? '1' : '0');
  }

  function openEditor(cat: string) {
    setEditing(cat);
    setDraft(cat);
    setEmojiDraft(categories.find((c) => c.name === cat)?.emoji ?? '');
    setConfirmDelete(false);
    setCatError('');
  }

  async function saveRename(e: Event, id: number) {
    e.preventDefault();
    const name = draft.trim();
    if (!name) return;
    try {
      await onRenameCategory(id, name, emojiDraft);
      setEditing(null);
    } catch (err: unknown) {
      setCatError(err instanceof Error ? err.message : 'Nie udało się zmienić nazwy');
    }
  }

  async function removeCategory(id: number) {
    try {
      await onDeleteCategory(id);
      setEditing(null);
    } catch (err: unknown) {
      setCatError(err instanceof Error ? err.message : 'Nie udało się usunąć kategorii');
    }
  }

  const query = normalize(q.trim());
  const filtered = query
    ? foods.filter(
        (f) =>
          normalize(f.name).includes(query) ||
          f.meal_names.some((m) => normalize(m).includes(query)),
      )
    : foods;

  const { groups, list } = sortFoods(filtered, sort, categories.map((c) => c.name));
  const { untried, tried } = overdueBuckets(filtered);
  const okCount = filtered.filter((f) => foodStatus(f) === 'ok').length;
  const foldedCount = groups ? groups.filter(([cat]) => collapsed.includes(cat)).length : 0;

  return (
    <div class="page">
      <div class="meals-head">
        <h2 class="page-title">🍽️ Jedzenie</h2>
        <div class="meals-head-actions">
          <button class="btn-ghost meals-new" onClick={onNewMeal}>
            🍲 Złóż danie
          </button>
          <button class="btn-primary meals-new" onClick={onNew}>
            ＋ Nowy produkt
          </button>
        </div>
      </div>
      <p class="page-subtitle">
        Co maluch już jadł i ile prób ma za sobą. Pojedyncze jedzenie logujesz w <b>+1</b>, a gdy
        zjadł kilka rzeczy naraz („gruszka, banan i jajko”) — <b>złóż z nich danie</b> i loguj cały
        posiłek jednym tapnięciem.
      </p>

      {foods.length > 0 && (
        <div class="filter-bar">
          <span class="filter-icon" aria-hidden="true">🔍</span>
          <input
            class="input filter-input"
            type="search"
            value={q}
            placeholder="Szukaj produktu lub dania w składzie…"
            aria-label="filtruj produkty"
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
          />
          {q && (
            <button class="filter-clear" aria-label="wyczyść filtr" onClick={() => setQ('')}>
              ×
            </button>
          )}
        </div>
      )}

      <div class="stats-row">
        {stats && (
          <>
            {stats.birth_date && (
              <div class="stat-chip">
                <b>{stats.baby_age_months} mies. {stats.baby_age_days > 0 ? `${stats.baby_age_days} dn.` : ''}</b>
                <span>wiek malucha</span>
              </div>
            )}
            {stats.started ? (
              <div class="stat-chip">
                <b>{stats.days_since_start}</b>
                <span>dzień od startu</span>
              </div>
            ) : stats.days_until_start > 0 ? (
              <div class="stat-chip stat-chip-hot">
                <b>⏳ {stats.days_until_start}</b>
                <span>dn. do startu diety</span>
              </div>
            ) : null}
            <div class="stat-chip">
              <b>{stats.foods_total}</b>
              <span>produktów</span>
            </div>
            <div class="stat-chip stat-chip-ok">
              <b>✓ {okCount || stats.foods_ok}</b>
              <span>OK — nie trzeba już testować</span>
            </div>
            {stats.foods_tried_today > 0 && (
              <div class="stat-chip stat-chip-hot">
                <b>{stats.foods_tried_today}</b>
                <span>dziś</span>
              </div>
            )}
          </>
        )}
      </div>

      <div class="sort-bar">
        <button class={sort === 'priorytet' ? 'sort-btn active' : 'sort-btn'} onClick={() => changeSort('priorytet')}>
          🎯 Priorytet
        </button>
        <button class={sort === 'zalegle' ? 'sort-btn active' : 'sort-btn'} onClick={() => changeSort('zalegle')}>
          ⏳ Zaległe
        </button>
        <button class={sort === 'kategorie' ? 'sort-btn active' : 'sort-btn'} onClick={() => changeSort('kategorie')}>
          🗂️ Kategorie
        </button>
        <button class={sort === 'az' ? 'sort-btn active' : 'sort-btn'} onClick={() => changeSort('az')}>
          🔤 A–Z
        </button>
      </div>

      {sort === 'priorytet' && (
        <div class="sort-legend">
          Najpierw te, których warto spróbować: <b>nowe</b>, potem <b>wrócić</b> (nie zjadł),
          na końcu <b>✓ OK</b>.
        </div>
      )}

      {sort === 'zalegle' && (
        <div class="sort-legend">
          Od najdawniejszej ostatniej próby — produkty, których maluch dawno nie widział, są na górze.
          Nigdy niepróbowane mają osobną, zwijaną sekcję.
        </div>
      )}

      {foods.length === 0 && (
        <div class="empty-state">
          <div class="empty-emoji">🍽️</div>
          <p>Lista jest pusta — dodaj pierwsze jedzenie!</p>
        </div>
      )}

      {foods.length > 0 && filtered.length === 0 && (
        <div class="empty-state">
          <div class="empty-emoji">🔍</div>
          <p>
            Nic nie pasuje do „{q}” — sprawdź pisownię albo dodaj produkt przyciskiem
            <b> ＋ Nowy produkt</b>.
          </p>
        </div>
      )}

      {sort === 'zalegle' && filtered.length > 0 && (
        <>
          <section class="food-group">
            <div class="group-head">
              <button
                class="group-title"
                aria-expanded={untriedOpen}
                title={untriedOpen ? 'Zwiń sekcję' : 'Rozwiń sekcję'}
                onClick={toggleUntried}
              >
                <span class="group-chevron">{untriedOpen ? '▼' : '▶'}</span>
                🌱 Nigdy nie próbowane
                <span class="group-count">{untried.length}</span>
              </button>
            </div>
            {untriedOpen ? (
              untried.length > 0 ? (
                untried.map((f) => (
                  <FoodRow key={f.id} f={f} cats={categories} showCat onOpen={onOpenDetail} onPlus={onPlus} />
                ))
              ) : (
                <p class="group-collapsed-hint">Każdy produkt ma już za sobą przynajmniej jedną próbę 🎉</p>
              )
            ) : (
              <p class="group-collapsed-hint">
                {untried.length > 0
                  ? `zwinięte — tapnij, żeby zobaczyć ${untried.length}`
                  : 'brak produktów bez prób'}
              </p>
            )}
          </section>
          <section class="food-group">
            <div class="group-head">
              <div class="group-title group-title-static">⏳ Dawno nie próbowane</div>
              <span class="group-count">{tried.length}</span>
            </div>
            {tried.map((f) => (
              <FoodRow key={f.id} f={f} cats={categories} showCat showAge onOpen={onOpenDetail} onPlus={onPlus} />
            ))}
          </section>
        </>
      )}

      {list && (
        <div class="food-list">
          {list.map((f) => (
            <FoodRow key={f.id} f={f} cats={categories} showCat={true} onOpen={onOpenDetail} onPlus={onPlus} />
          ))}
        </div>
      )}

      {groups && (
        <div class="groups-bar">
          <button
            class="group-toggle-all"
            onClick={() => setCollapsedCats(foldedCount > 0 ? [] : groups.map(([cat]) => cat))}
          >
            {foldedCount > 0 ? '↕ Rozwiń wszystko' : '↕ Zwiń wszystko'}
          </button>
        </div>
      )}

      {groups &&
        groups.map(([cat, items]) => {
          const folded = collapsed.includes(cat);
          const meta = categories.find((c) => c.name === cat);
          const isEditing = editing === cat;
          return (
            <section class="food-group" key={cat}>
              <div class="group-head">
                <button
                  class="group-title"
                  aria-expanded={!folded}
                  title={folded ? 'Rozwiń kategorię' : 'Zwiń kategorię'}
                  onClick={() => toggleCat(cat)}
                >
                  <span class="group-chevron">{folded ? '▶' : '▼'}</span>
                  {categoryEmoji(cat, categories)} {categoryLabel(cat)}
                  <span class="group-count">
                    {items.filter((f) => foodStatus(f) === 'ok').length}/{items.length}
                  </span>
                </button>
                {meta && (
                  <button
                    class="group-edit"
                    aria-label="edytuj kategorię"
                    onClick={() => (isEditing ? setEditing(null) : openEditor(cat))}
                  >
                    {isEditing ? '×' : '✏️'}
                  </button>
                )}
              </div>
              {isEditing && meta && (
                <div class="cat-edit">
                  <form class="cat-edit-row" onSubmit={(e) => saveRename(e, meta.id)}>
                    <span class="cat-edit-emoji" aria-hidden="true">{emojiDraft || '✨'}</span>
                    <input
                      class="input"
                      value={draft}
                      onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
                      aria-label="nazwa kategorii"
                    />
                    <button class="btn-primary" type="submit" disabled={!draft.trim() || (draft.trim() === cat && emojiDraft === meta.emoji)}>
                      Zapisz
                    </button>
                  </form>
                  <div class="field">
                    <span class="field-label">Ikonka kategorii</span>
                    <EmojiField value={emojiDraft} onChange={setEmojiDraft} label="Ikonka kategorii" />
                  </div>
                  {confirmDelete ? (
                    <div class="cat-edit-row">
                      <span class="cat-edit-warn">Usunąć „{cat}”? Produkty zostaną w innych kategoriach.</span>
                      <button class="btn-danger" onClick={() => removeCategory(meta.id)}>
                        Tak, usuń
                      </button>
                      <button class="btn-ghost" onClick={() => setConfirmDelete(false)}>
                        Nie
                      </button>
                    </div>
                  ) : (
                    <button class="link-btn cat-edit-del" onClick={() => setConfirmDelete(true)}>
                      Usuń kategorię
                    </button>
                  )}
                  {catError && <div class="form-error">{catError}</div>}
                </div>
              )}
              {folded ? (
                <p class="group-collapsed-hint">zwinięte — tapnij, żeby rozwinąć</p>
              ) : (
                items.map((f) => (
                  <FoodRow key={f.id} f={f} cats={categories} showCat={false} onOpen={onOpenDetail} onPlus={onPlus} />
                ))
              )}
            </section>
          );
        })}
    </div>
  );
}