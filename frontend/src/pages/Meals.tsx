import { useState } from 'preact/hooks';
import { Category, Meal, mealIcon, mealItemIcon, ratingMeta, subMealIcon } from '../api';

interface Props {
  meals: Meal[];
  categories: Category[];
  onOpenDetail: (id: number) => void;
  onOpenFood: (id: number) => void;
  onPlus: (meal: Meal) => void;
  onNew: () => void;
}

// One line per dish: the name is what a parent looks for, the ingredients are
// one tap away. A wall of ingredient chips (and a try counter) made the list
// hard to scan, so the counter is gone from here and the composition is folded
// behind the row.
export function MealsPage({ meals, categories, onOpenDetail, onOpenFood, onPlus, onNew }: Props) {
  const [open, setOpen] = useState<number[]>([]);

  function toggle(id: number) {
    setOpen((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  return (
    <div class="page page-meals">
      <div class="meals-head">
        <h2 class="page-title">🍲 Dania</h2>
        <button class="btn-primary meals-new" onClick={onNew}>
          ＋ Nowe danie
        </button>
      </div>
      <p class="page-subtitle">
        Danie to zapisany zestaw produktów — np. „słoiczek dynia-marchewka-ziemniak + kasza
        manna”. Tapnij nazwę, żeby zobaczyć skład; <b>+1</b> zapisuje cały posiłek.
      </p>

      {meals.length === 0 && (
        <div class="empty-state">
          <div class="empty-emoji">🍲</div>
          <p>
            Nie masz jeszcze żadnego dania. Złóż je z produktów, które maluch je razem — np. „słoiczek
            dynia-marchewka-ziemniak + kasza manna” — i loguj cały posiłek jednym tapnięciem.
          </p>
          <button class="btn-primary" onClick={onNew}>
            ＋ Złóż pierwsze danie
          </button>
        </div>
      )}

      <div class="meal-list">
        {meals.map((m) => {
          const isOpen = open.includes(m.id);
          const profile = m.emoji ? 'meal-emoji' : 'meal-emoji meal-emoji-default';
          const parts = m.items.length + m.sub_meals.length;
          return (
            <div class={isOpen ? 'meal-card meal-card-open' : 'meal-card'} key={m.id}>
              <div class="meal-card-row">
                <button
                  class="meal-card-name"
                  aria-expanded={isOpen}
                  title={isOpen ? 'Zwiń skład' : 'Pokaż skład'}
                  onClick={() => toggle(m.id)}
                >
                  <span class={profile} aria-hidden="true">{mealIcon(m)}</span>
                  <span class="meal-card-title">
                    <span class="food-name">{m.name}</span>
                    <span class="meal-card-sub">
                      {m.last_rating > 0 && <span class="food-last-emoji" title="ostatnia próba">{ratingMeta(m.last_rating).emoji} </span>}
                      {parts} {parts === 1 ? 'składnik' : parts < 5 ? 'składniki' : 'składników'}
                      {m.last_note ? ` · 📝 ${m.last_note}` : ''}
                    </span>
                  </span>
                  <span class="meal-card-chevron" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                </button>
                <div class="meal-card-actions">
                  <button
                    class="btn-plus btn-plus-compact"
                    aria-label="dodaj próbę dania"
                    title="Zjedzone"
                    onClick={() => onPlus(m)}
                  >
                    <span class="btn-plus-plus">+1</span>
                  </button>
                </div>
              </div>

              {isOpen && (
                <div class="meal-card-items">
                  {m.items.map((it) => (
                    <button class="meal-item-chip meal-item-button" key={it.food_id} onClick={() => onOpenFood(it.food_id)} title={`Otwórz ${it.name}`}>
                      {mealItemIcon(it, categories)} {it.name}
                    </button>
                  ))}
                  {m.sub_meals.map((sm) => (
                    <button class="meal-item-chip meal-item-sub meal-item-button" key={sm.meal_id} onClick={() => onOpenDetail(sm.meal_id)} title={`Otwórz danie ${sm.name}`}>
                      {subMealIcon(sm)} {sm.name}
                      <span class="meal-item-sub-tag">danie</span>
                    </button>
                  ))}
                  <button class="link-btn meal-card-edit" onClick={() => onOpenDetail(m.id)}>
                    ✏️ Zmień skład, notatkę, historię ›
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
