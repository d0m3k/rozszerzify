import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { loadAuth, clearAuth, saveAuth, AuthState } from './stores/auth';
import { api, Category, Food, LogEntry, Meal, RankingEntry, Serving, ServingPatch, Stats, WeeklyData, errorMessage, mealItemIcon, normalize, subMealIcon } from './api';
import { initOffline, onFlushed, refreshPendingCount, retryNow } from './offline/queue';
import { expandMealProducts } from './offline/overlay';
import { useOfflineStatus } from './offline/status';
import { OfflineChip } from './components/OfflineChip';
import { LoginPage } from './pages/Login';
import { RegisterPage } from './pages/Register';
import { FoodsPage } from './pages/Foods';
import { FoodDetailPage } from './pages/FoodDetail';
import { AddFoodPage } from './pages/AddFood';
import { SearchPage } from './pages/Search';
import { RankingPage } from './pages/Ranking';
import { RecentPage } from './pages/Recent';
import { WeeklyPage } from './pages/Weekly';
import { MealsPage } from './pages/Meals';
import { MealDetailPage } from './pages/MealDetail';
import { AddMealPage } from './pages/AddMeal';
import { RatingSheet } from './components/RatingSheet';

type Page = 'foods' | 'meals' | 'meal' | 'add-meal' | 'ranking' | 'recent' | 'weekly' | 'add' | 'search' | 'detail';

interface Toast {
  msg: string;
  action?: { label: string; fn: () => void };
}

// ── Hash routing: #/foods, #/foods/{id}, #/meals, #/meals/{id},
//    #/meals/new, #/ranking, #/recent, #/add, #/search ───────────────────
function parseHash(): { page: Page; id: number } {
  const h = window.location.hash.replace(/^#\/?/, '');
  const parts = h.split('/').filter(Boolean);
  if (parts[0] === 'foods' && parts[1]) {
    const id = parseInt(parts[1], 10);
    return { page: 'detail', id: Number.isFinite(id) ? id : 0 };
  }
  if (parts[0] === 'foods') return { page: 'foods', id: 0 };
  if (parts[0] === 'meals' && parts[1] === 'new') return { page: 'add-meal', id: 0 };
  if (parts[0] === 'meals' && parts[1]) {
    const id = parseInt(parts[1], 10);
    return { page: 'meal', id: Number.isFinite(id) ? id : 0 };
  }
  if (parts[0] === 'meals') return { page: 'meals', id: 0 };
  if (parts[0] === 'ranking' || parts[0] === 'recent' || parts[0] === 'weekly' || parts[0] === 'add' || parts[0] === 'search') {
    return { page: parts[0], id: 0 };
  }
  return { page: 'foods', id: 0 };
}

export function App() {
  const init = parseHash();
  const [auth, setAuth] = useState<AuthState | null>(loadAuth);
  const [page, setPage] = useState<Page>(init.page);
  const [selId, setSelId] = useState(init.id);
  const [foods, setFoods] = useState<Food[]>([]);
  const [meals, setMeals] = useState<Meal[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [ranking, setRanking] = useState<RankingEntry[]>([]);
  const [rankLoaded, setRankLoaded] = useState(false);
  const [weekly, setWeekly] = useState<WeeklyData | null>(null);
  const [weeklyLoaded, setWeeklyLoaded] = useState(false);
  const [sheetFor, setSheetFor] = useState<Food | null>(null);
  const [mealSheetFor, setMealSheetFor] = useState<Meal | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [tick, setTick] = useState(0);
  const [showRegister, setShowRegister] = useState(false);
  const [registerPrefill, setRegisterPrefill] = useState('');
  // Name typed in the global search that the user wants to turn into a meal.
  const [mealDraftName, setMealDraftName] = useState('');
  // Product carried into the meal composer ("zjedzone z czymś jeszcze").
  const [mealDraftFoods, setMealDraftFoods] = useState<number[]>([]);
  const toastTimer = useRef<number | null>(null);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  function showToast(msg: string, opts: { action?: Toast['action']; duration?: number } = {}) {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ msg, action: opts.action });
    toastTimer.current = window.setTimeout(() => setToast(null), opts.duration ?? 3500);
  }

  // Routing: state is driven by the hash (browser back/forward + deep links work).
  useEffect(() => {
    if (!window.location.hash) window.location.hash = '/foods';
    const onHash = () => {
      const { page: p, id } = parseHash();
      setPage(p);
      setSelId(id);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // On-screen keyboard: phones shrink the visual viewport without resizing the
  // layout viewport, so the scroll area keeps its full height and the last
  // results end up hidden under the keyboard. Expose the covered height as
  // --kb; the CSS uses it as extra bottom padding.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty('--kb', `${Math.round(kb)}px`);
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
    };
  }, []);

  function go(p: Page, id = 0) {
    const hash = p === 'detail' ? `#/foods/${id}` : p === 'meal' ? `#/meals/${id}` : p === 'add-meal' ? '#/meals/new' : `#/${p}`;
    if (hash === window.location.hash) {
      setPage(p);
      setSelId(id);
    } else {
      window.location.hash = hash;
    }
  }

  useEffect(() => {
    if (!auth) return;
    api.listFoods().then(setFoods).catch(() => {});
    api.listMeals().then(setMeals).catch(() => {});
    api.listCategories().then(setCategories).catch(() => {});
    api.stats().then(setStats).catch(() => {});
  }, [auth, tick]);

  // Offline queue: drain on start / reconnect, refresh when something landed,
  // and tell the parent what happened.
  useEffect(() => {
    initOffline();
    void refreshPendingCount();
    return onFlushed((r) => {
      if (r.sent > 0) {
        showToast(`☁️ Wysłano ${r.sent} ${r.sent === 1 ? 'zapis' : 'zapisy'} offline`);
        refresh();
      }
      if (r.problems.length > 0) {
        showToast(`Nie udało się wysłać: ${r.problems[0]}`, { duration: 7000, action: { label: 'OK', fn: () => {} } });
      }
    });
  }, []);

  const offline = useOfflineStatus();

  useEffect(() => {
    if (!auth || page !== 'ranking') return;
    setRankLoaded(false);
    api.ranking().then((r) => { setRanking(r); setRankLoaded(true); }).catch(() => setRankLoaded(true));
  }, [auth, page, tick]);

  useEffect(() => {
    if (!auth || page !== 'weekly') return;
    setWeeklyLoaded(false);
    api.weekly().then((d) => { setWeekly(d); setWeeklyLoaded(true); }).catch(() => setWeeklyLoaded(true));
  }, [auth, page, tick]);

  function handleLogin(state: AuthState) {
    saveAuth(state);
    setAuth(state);
    go('foods');
  }

  function handleLogout() {
    // Queued taps are stored per account and only replay after this account
    // logs in again — worth one confirmation while they are still unsent.
    if (
      offline.pending > 0 &&
      !window.confirm(
        `Na tym telefonie czeka ${offline.pending} ${offline.pending === 1 ? 'zmiana' : 'zmiany'} offline. ` +
          'Wyślą się po ponownym zalogowaniu. Wylogować mimo to?',
      )
    ) {
      return;
    }
    clearAuth();
    setAuth(null);
  }

  async function handleTry(foodId: number, rating: number, note?: string, triedAt?: string) {
    try {
      const res = await api.tryFood(foodId, rating, note, triedAt);
      if (res.queued) showToast('📴 Zapisane offline — wyślę, gdy wróci internet', { duration: 4000 });
    } catch (err) {
      showToast(`Nie udało się zapisać: ${errorMessage(err)}`);
    } finally {
      setSheetFor(null);
      refresh();
    }
  }

  async function handleTryMeal(meal: Meal, rating: number, note?: string, triedAt?: string, extras: number[] = []) {
    try {
      const res = await api.tryMeal(meal.id, rating, note, triedAt, meal.name, extras);
      if (res.queued) {
        showToast('📴 Zapisane offline — wyślę, gdy wróci internet', { duration: 4000 });
      } else {
        const parts = [
          `${meal.expanded_foods} ${meal.expanded_foods === 1 ? 'produkt' : 'produkty'}`,
          ...(meal.expanded_meals > 0
            ? [`${meal.expanded_meals} ${meal.expanded_meals === 1 ? 'danie-składnik' : 'dania-składniki'}`]
            : []),
          ...(extras.length > 0
            ? [`${extras.length} ${extras.length === 1 ? 'dodatek' : 'dodatki'}`]
            : []),
        ];
        showToast(`✓ ${meal.name} — +1 danie i ${parts.join(' + ')}`);
      }
    } catch (err) {
      showToast(`Nie udało się zapisać: ${errorMessage(err)}`);
    } finally {
      setMealSheetFor(null);
      refresh();
    }
  }

  // Restore a removed try (undo) by re-adding it with the same rating, note
  // and original timestamp.
  async function restoreTry(foodId: number, entry: LogEntry) {
    try {
      await api.tryFood(foodId, entry.rating, entry.note, entry.tried_at);
      showToast('✓ Próba przywrócona');
      refresh();
    } catch {
      showToast('Nie udało się przywrócić');
    }
  }

  // Removing one specific ✕ entry from the meal history (undo offered). A meal
  // event is restored with the same rating, note and timestamp, which also
  // re-adds the ingredient tries.
  async function restoreMealTry(mealId: number, entry: LogEntry) {
    try {
      await api.tryMeal(mealId, entry.rating, entry.note, entry.tried_at);
      showToast('✓ Próba dania przywrócona');
      refresh();
    } catch {
      showToast('Nie udało się przywrócić');
    }
  }

  async function handleRemoveMealLog(mealId: number, entry: LogEntry) {
    try {
      const res = await api.deleteMealLog(mealId, entry.id, entry.rating);
      refresh();
      showToast(res.queued ? '📴 Usunięcie zapisane offline' : 'Usunięto próbę dania (i próby produktów)', {
        action: { label: 'Cofnij', fn: () => restoreMealTry(mealId, entry) },
        duration: 6000,
      });
    } catch (err) {
      showToast(`Nie udało się usunąć: ${errorMessage(err)}`);
    }
  }

  // "Ostatnie" edits a recorded serving in place: rating, note, when it was
  // eaten and — for a meal — which products it counted. Errors are rethrown so
  // the inline editor can show the server's message.
  async function handleSaveServing(serving: Serving, patch: ServingPatch): Promise<boolean> {
    if (serving.kind === 'meal' && serving.meal_id) {
      const res = await api.updateMealLog(
        serving.meal_id,
        serving.log_id,
        { rating: patch.rating, note: patch.note, tried_at: patch.tried_at, items: patch.items, extras: patch.extras },
        { rating: serving.rating },
      );
      refresh();
      showToast(res.queued ? '📴 Poprawka czeka na internet' : '✓ Poprawiono posiłek');
      return true;
    }
    if (serving.kind === 'food' && serving.food_id) {
      const res = await api.updateLog(
        serving.food_id,
        serving.log_id,
        { rating: patch.rating, note: patch.note, tried_at: patch.tried_at },
        { rating: serving.rating },
      );
      refresh();
      showToast(res.queued ? '📴 Poprawka czeka na internet' : '✓ Poprawiono wpis');
      return true;
    }
    return false;
  }

  // Removing a serving from "Ostatnie" reuses the product/meal undo paths, so
  // the toast offers "Cofnij" exactly like the detail screens do.
  async function handleDeleteServing(serving: Serving) {
    const entry: LogEntry = {
      id: serving.log_id,
      note: serving.note,
      rating: serving.rating,
      tried_at: serving.tried_at,
      meal_log_id: null,
      meal_name: serving.kind === 'meal' ? serving.meal_name ?? '' : '',
    };
    if (serving.kind === 'meal' && serving.meal_id) {
      await handleRemoveMealLog(serving.meal_id, entry);
    } else if (serving.kind === 'food' && serving.food_id) {
      await handleRemoveLog(serving.food_id, entry);
    }
    refresh();
  }

  // Removing one specific ✕ entry from the history log (undo offered).
  async function handleRemoveLog(foodId: number, entry: LogEntry) {
    try {
      const res = await api.deleteLog(foodId, entry.id, entry.rating);
      refresh();
      showToast(res.queued ? '📴 Usunięcie zapisane offline' : 'Usunięto próbę', {
        action: { label: 'Cofnij', fn: () => restoreTry(foodId, entry) },
        duration: 6000,
      });
    } catch (err) {
      showToast(`Nie udało się usunąć: ${errorMessage(err)}`);
    }
  }

  // Product/meal settings are edited rarely and describe the plan, not a tap
  // that already happened — they are deliberately not queued offline.
  async function handleSave(
    foodId: number,
    patch: { name?: string; emoji?: string; categories?: string[]; notes?: string; target?: number },
  ): Promise<boolean> {
    try {
      await api.updateFood(foodId, patch);
      refresh();
      showToast('✓ Zapisano');
      return true;
    } catch (err) {
      showToast(`Nie zapisano: ${errorMessage(err)}`);
      return false;
    }
  }

  async function handleSaveMeal(
    mealId: number,
    patch: { name?: string; emoji?: string; notes?: string; target?: number; items?: number[]; sub_meals?: number[] },
  ): Promise<boolean> {
    try {
      await api.updateMeal(mealId, patch);
      refresh();
      showToast('✓ Zapisano danie');
      return true;
    } catch (err) {
      showToast(`Nie zapisano: ${errorMessage(err)}`);
      return false;
    }
  }

  // Creating a category inline (food forms) returns it so the form can select it.
  async function handleCreateCategory(name: string): Promise<Category> {
    const created = await api.createCategory(name);
    setCategories((prev) => [...prev, created].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'pl')));
    return created;
  }

  async function handleRenameCategory(id: number, name: string, emoji: string) {
    await api.updateCategory(id, { name, emoji });
    refresh();
    showToast('✓ Kategoria zmieniona');
  }

  async function handleDeleteCategory(id: number) {
    await api.deleteCategory(id);
    refresh();
    showToast('Kategoria usunięta');
  }

  async function handleDelete(foodId: number) {
    try {
      await api.deleteFood(foodId);
      go('foods');
      refresh();
      showToast('Usunięto z listy');
    } catch (err) {
      showToast(`Nie usunięto: ${errorMessage(err)}`);
    }
  }

  async function handleDeleteMeal(mealId: number) {
    try {
      await api.deleteMeal(mealId);
      go('meals');
      refresh();
      showToast('Usunięto danie');
    } catch (err) {
      showToast(`Nie usunięto: ${errorMessage(err)}`);
    }
  }

  async function handleQuickAdd(name: string, cats: string[]) {
    try {
      const created = await api.createFood({ name, categories: cats });
      setSheetFor(created);
      refresh();
    } catch {
      const existing = foods.find((f) => normalize(f.name) === normalize(name));
      if (existing) setSheetFor(existing);
    }
  }

  // Creating a product from inside a meal's composition picker: the picker
  // needs the created food back so it can select it immediately.
  async function handleCreateFood(input: { name: string; category: string }): Promise<Food> {
    const created = await api.createFood({ name: input.name, categories: [input.category] });
    setFoods((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name, 'pl')));
    refresh();
    showToast(`➕ Dodano produkt „${created.name}” do składu`);
    return created;
  }

  if (!auth) {
    return (
      <div class="app-container">
        <div class="app-content">
          {showRegister ? (
            <RegisterPage
              prefill={registerPrefill}
              onDone={(u) => {
                if (u) setRegisterPrefill(u);
                setShowRegister(false);
              }}
            />
          ) : (
            <LoginPage
              onLogin={handleLogin}
              onRegister={() => setShowRegister(true)}
              registerPrefill={registerPrefill}
            />
          )}
        </div>
      </div>
    );
  }

  const selFood = foods.find((f) => f.id === selId);
  const selMeal = meals.find((m) => m.id === selId);

  return (
    <div class="app-container app-logged">
      <header class="topbar">
        <div class="topbar-left">
          <span class="topbar-logo">🥣</span>
          <span class="topbar-title">Rozszerzify</span>
          <span class="topbar-user">{auth.username}</span>
          <OfflineChip
            status={offline}
            onRetry={() => {
              void retryNow();
            }}
          />
        </div>
        <button class="btn-ghost topbar-logout" onClick={handleLogout}>
          Wyloguj
        </button>
      </header>

      <div class="app-content">
        {!offline.online && foods.length === 0 && (
          <p class="offline-hint">
            📴 Brak internetu i brak zapisanych danych na tym telefonie. Połącz się raz, żeby lista
            produktów trafiła do pamięci offline.
          </p>
        )}
        {page === 'foods' && (
          <FoodsPage
            foods={foods}
            stats={stats}
            categories={categories}
            onOpenDetail={(id) => go('detail', id)}
            onPlus={(f) => setSheetFor(f)}
            onNew={() => go('add')}
            onNewMeal={() => {
              setMealDraftName('');
              setMealDraftFoods([]);
              go('add-meal');
            }}
            onRenameCategory={handleRenameCategory}
            onDeleteCategory={handleDeleteCategory}
          />
        )}
        {page === 'meals' && (
          <MealsPage
            meals={meals}
            categories={categories}
            onOpenDetail={(id) => go('meal', id)}
            onOpenFood={(id) => go('detail', id)}
            onPlus={(m) => setMealSheetFor(m)}
            onNew={() => { setMealDraftName(''); setMealDraftFoods([]); go('add-meal'); }}
          />
        )}
        {page === 'add-meal' && (
          <AddMealPage
            foods={foods}
            meals={meals}
            categories={categories}
            onBack={() => { setMealDraftFoods([]); go('meals'); }}
            // Same flow as a quick-added product: the dish is usually composed
            // because the kid just ate it, so the rating sheet opens right
            // away — one tap records the first serving (all products too).
            onAdded={(m) => {
              setMealDraftName('');
              setMealDraftFoods([]);
              setMeals((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
              go('meals');
              refresh();
              showToast('➕ Dodano danie — zapisz, jak smakowało');
              setMealSheetFor(m);
            }}
            onCreateFood={handleCreateFood}
            prefillName={mealDraftName}
            prefillFoods={mealDraftFoods}
          />
        )}
        {page === 'meal' && selMeal && (
          <MealDetailPage
            meal={selMeal}
            foods={foods}
            meals={meals}
            categories={categories}
            onBack={() => go('meals')}
            onPlus={() => setMealSheetFor(selMeal)}
            onRemoveLog={(entry) => handleRemoveMealLog(selMeal.id, entry)}
            onSave={(patch) => handleSaveMeal(selMeal.id, patch)}
            onDelete={() => handleDeleteMeal(selMeal.id)}
            onOpenFood={(id) => go('detail', id)}
            onOpenMeal={(id) => go('meal', id)}
            onCreateFood={handleCreateFood}
          />
        )}
        {page === 'ranking' && (
          <RankingPage
            ranking={ranking}
            loading={!rankLoaded}
            onOpenDetail={(id) => go('detail', id)}
          />
        )}
        {page === 'weekly' && (
          <WeeklyPage data={weekly} loading={!weeklyLoaded} />
        )}
        {page === 'recent' && (
          <RecentPage
            tick={tick}
            foods={foods}
            categories={categories}
            onOpenFood={(id) => go('detail', id)}
            onOpenMeal={(id) => go('meal', id)}
            onSaveServing={handleSaveServing}
            onDeleteServing={handleDeleteServing}
            onCreateFood={handleCreateFood}
          />
        )}
        {page === 'search' && (
          <SearchPage
            foods={foods}
            meals={meals}
            categories={categories}
            onBack={() => go('foods')}
            onPick={(f) => setSheetFor(f)}
            onPlusMeal={(m) => setMealSheetFor(m)}
            onOpenMeal={(id) => go('meal', id)}
            onQuickAdd={handleQuickAdd}
            onFullForm={() => go('add')}
            onNewMeal={(name) => { setMealDraftName(name); go('add-meal'); }}
          />
        )}
        {page === 'add' && (
          <AddFoodPage
            categories={categories}
            onBack={() => go('foods')}
            onAdded={() => { go('foods'); refresh(); showToast('➕ Dodano'); }}
            onCreateCategory={handleCreateCategory}
          />
        )}
        {page === 'detail' && selFood && (
          <FoodDetailPage
            food={selFood}
            categories={categories}
            onBack={() => go('foods')}
            onPlus={() => setSheetFor(selFood)}
            onRemoveLog={(entry) => handleRemoveLog(selFood.id, entry)}
            onSave={(patch) => handleSave(selFood.id, patch)}
            onCreateCategory={handleCreateCategory}
            onCompose={() => {
              setMealDraftName('');
              setMealDraftFoods([selFood.id]);
              go('add-meal');
            }}
            onDelete={() => handleDelete(selFood.id)}
          />
        )}
      </div>

      <nav class="bottom-nav">
        <button class={page === 'foods' || page === 'detail' ? 'nav-btn active' : 'nav-btn'} onClick={() => go('foods')}>
          <span class="nav-icon">🍽️</span>
          <span>Jedzenie</span>
        </button>
        <button class={page === 'meals' || page === 'meal' || page === 'add-meal' ? 'nav-btn active' : 'nav-btn'} onClick={() => go('meals')}>
          <span class="nav-icon">🍲</span>
          <span>Dania</span>
        </button>
        <button class="nav-add" onClick={() => go('search')} aria-label="szybkie dodawanie i wyszukiwanie — produkty i dania">
          +
        </button>
        <button class={page === 'recent' ? 'nav-btn active' : 'nav-btn'} onClick={() => go('recent')}>
          <span class="nav-icon">🕒</span>
          <span>Ostatnie</span>
        </button>
        <button class={page === 'weekly' ? 'nav-btn active' : 'nav-btn'} onClick={() => go('weekly')}>
          <span class="nav-icon">📊</span>
          <span>Tydzień</span>
        </button>
        <button class={page === 'ranking' ? 'nav-btn active' : 'nav-btn'} onClick={() => go('ranking')}>
          <span class="nav-icon">🏆</span>
          <span>Ranking</span>
        </button>
      </nav>

      {sheetFor && (
        <RatingSheet
          key={`food-${sheetFor.id}`}
          foodName={sheetFor.name}
          subtitle={
            sheetFor.meal_names.length > 0
              ? `🍲 produkt wchodzi w skład dań: ${sheetFor.meal_names.join(' · ')}`
              : undefined
          }
          onSelect={(r, note, triedAt) => handleTry(sheetFor.id, r, note, triedAt)}
          onClose={() => setSheetFor(null)}
          onCompose={() => {
            const id = sheetFor.id;
            setSheetFor(null);
            setMealDraftName('');
            setMealDraftFoods([id]);
            go('add-meal');
          }}
          composeLabel="🍲 Zjedzone z czymś jeszcze? Złóż z tego danie →"
        />
      )}

      {mealSheetFor && (
        <RatingSheet
          key={`meal-${mealSheetFor.id}`}
          foodName={mealSheetFor.name}
          subtitle={`🍲 danie z: ${[
            ...mealSheetFor.items.map((it) => `${mealItemIcon(it, categories)} ${it.name}`),
            ...mealSheetFor.sub_meals.map((sm) => `${subMealIcon(sm)} ${sm.name}`),
          ].join(' · ')}`}
          foods={foods.filter(
            (f) => !expandMealProducts(meals, mealSheetFor.id).some((it) => it.food_id === f.id),
          )}
          categories={categories}
          onCreateFood={handleCreateFood}
          onSelect={(r, note, triedAt, extras) => handleTryMeal(mealSheetFor, r, note, triedAt, extras)}
          onClose={() => setMealSheetFor(null)}
          onCompose={() => {
            const id = mealSheetFor.id;
            setMealSheetFor(null);
            go('meal', id);
          }}
          composeLabel="✏️ Dorzucić składnik do tego dania? →"
        />
      )}

      {toast && (
        <div class="toast">
          <span class="toast-msg">{toast.msg}</span>
          {toast.action && (
            <button
              class="toast-action"
              onClick={() => {
                toast.action!.fn();
                setToast(null);
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}