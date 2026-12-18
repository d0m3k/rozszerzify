import { useEffect, useRef, useState } from 'preact/hooks';
import { Category, Food, Meal, api } from '../api';
import { EmojiField } from '../components/EmojiField';
import { MealFoodPicker } from '../components/MealFoodPicker';
import { MealSubMealPicker } from '../components/MealSubMealPicker';

interface Props {
  foods: Food[];
  meals: Meal[];
  categories: Category[];
  onBack: () => void;
  /** Called with the freshly created meal (App opens the rating sheet for it). */
  onAdded: (meal: Meal) => void;
  /** Creates a missing product from inside the composition picker. */
  onCreateFood: (input: { name: string; category: string }) => Promise<Food>;
  /** Name carried over from search ("Złóż z tego nowe danie"). */
  prefillName?: string;
  /**
   * Products carried over from "zjedzone z czymś jeszcze": the form opens with
   * the food already in the composition, so the parent only adds the second
   * thing and saves one dish instead of logging a half-eaten serving.
   */
  prefillFoods?: number[];
}

const DEFAULT_TARGET = 15;

export function AddMealPage({ foods, meals, categories, onBack, onAdded, onCreateFood, prefillName = '', prefillFoods = [] }: Props) {
  const [name, setName] = useState(prefillName);
  const [emoji, setEmoji] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<number[]>(prefillFoods);
  const [subMeals, setSubMeals] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const hasComposition = items.length + subMeals.length > 0;

  useEffect(() => {
    requestAnimationFrame(() => nameRef.current?.focus());
  }, []);

  async function submit(e: Event) {
    e.preventDefault();
    const n = name.trim();
    if (!n || !hasComposition) return;
    setBusy(true);
    setError('');
    try {
      const meal = await api.createMeal({
        name: n,
        emoji,
        notes,
        target: DEFAULT_TARGET,
        items,
        sub_meals: subMeals,
      });
      onAdded(meal);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Nie udało się dodać dania');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="page page-form">
      <div class="detail-header">
        <button class="btn-ghost btn-back" onClick={onBack}>
          ← Wróć
        </button>
        <div class="detail-title">
          <h2>🍲 Nowe danie</h2>
        </div>
      </div>

      <form class="card" onSubmit={submit}>
        {prefillFoods.length > 0 && (
          <p class="cat-hint meal-prefill-hint">
            🍲 Pierwszy składnik jest już wybrany — dodaj drugi (np. kaszkę), nadaj daniu nazwę i
            zapisz. Od teraz cały posiłek logujesz jednym tapnięciem.
          </p>
        )}
        <label class="field">
          <span class="field-label">Nazwa dania</span>
          <input
            class="input input-xl"
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
            placeholder="np. gruszka, banan i jajko"
            ref={nameRef}
            autocapitalize="none"
            autoComplete="off"
            autoFocus
            required
          />
        </label>

        <div class="field">
          <span class="field-label">
            Co zjadł w tym posiłku? Zaznacz <b>wszystkie</b> produkty
            {items.length > 0 && <span class="meal-selected-count"> · wybrane: {items.length}</span>}
          </span>
          <MealFoodPicker foods={foods} categories={categories} selected={items} onChange={setItems} onCreateFood={onCreateFood} />
          <p class="cat-hint">
            Np. gruszka + banan + jajko: tapnij każdy produkt na liście (✓), a potem nazwij posiłek.
            Jedno <b>+1</b> na liście dań zapisze próbę każdemu z nich.
          </p>
        </div>

        <div class="field">
          <span class="field-label">…a może z gotowych dań? (np. zupka na rosole)</span>
          <MealSubMealPicker meals={meals} mealId={0} selected={subMeals} onChange={setSubMeals} />
          <p class="cat-hint">
            Zjedzenie dania doda +1 daniu, każdemu produktowi <b>i każdemu daniu-składnikowi</b>. Produkt lub danie
            występujące kilka razy w składzie liczy się tylko raz.
          </p>
        </div>

        <details class="field meal-icon-field">
          <summary class="field-label">Ikonka (opcjonalnie — domyślnie 🍲)</summary>
          <EmojiField value={emoji} onChange={setEmoji} label="Ikonka dania" />
        </details>

        <label class="field">
          <span class="field-label">Notatka (opcjonalnie)</span>
          <textarea class="input" rows={2} value={notes} onInput={(e) => setNotes((e.target as HTMLTextAreaElement).value)} placeholder="np. podawać letnie, z łyżeczki…" />
        </label>

        {!hasComposition && <p class="muted">Wybierz co najmniej jeden produkt lub danie.</p>}
        {error && <div class="form-error">{error}</div>}
        <button class="btn-primary btn-block btn-lg" type="submit" disabled={busy || !name.trim() || !hasComposition}>
          {busy ? 'Dodawanie…' : 'Dodaj danie'}
        </button>
      </form>
    </div>
  );
}
