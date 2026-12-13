import { useState } from 'preact/hooks';
import { Category, Food, RATINGS, localInputValue } from '../api';
import { MealFoodPicker } from './MealFoodPicker';
import { NotePresets } from './NotePresets';

interface Props {
  foodName: string;
  /** Extra line under the title, e.g. the meal the food belongs to. */
  subtitle?: string;
  /** triedAt is an RFC3339 timestamp, or undefined for "just now". */
  onSelect: (rating: number, note: string, triedAt?: string, extras?: number[]) => void;
  onClose: () => void;
  /**
   * "Zjedzone z czymś jeszcze": opens the meal composer with this food in the
   * composition, so a serving of two things is logged as one dish instead of
   * one product with a half-truth.
   */
  onCompose?: () => void;
  composeLabel?: string;
  /**
   * When set (meal sheet), shows a product picker for what the dish was served
   * with. Those products join this one serving as extras: they get a try and
   * appear under the dish in "Ostatnie", but never enter its recipe — so a
   * combination is not turned into a new dish.
   */
  foods?: Food[];
  categories?: Category[];
  onCreateFood?: (input: { name: string; category: string }) => Promise<Food>;
}

export function RatingSheet({ foodName, subtitle, onSelect, onClose, onCompose, composeLabel, foods, categories, onCreateFood }: Props) {
  const [note, setNote] = useState('');
  const [when, setWhen] = useState(() => localInputValue(new Date()));
  const [editWhen, setEditWhen] = useState(false);
  const [extras, setExtras] = useState<number[]>([]);
  const extrasEnabled = !!foods && !!categories;

  const maxNow = localInputValue(new Date());
  const isNow = when === maxNow;
  const whenDate = new Date(when); // no offset → parsed as local time
  const whenLabel = Number.isNaN(whenDate.getTime())
    ? when
    : whenDate.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return (
    <div class="sheet-overlay" onClick={onClose}>
      <div class="sheet" onClick={(e) => e.stopPropagation()}>
        <div class="sheet-handle" />
        <h3 class="sheet-title">
          Jak zjadł <b>{foodName}</b>?
        </h3>
        {subtitle && <p class="sheet-subtitle">{subtitle}</p>}
        <input
          class="input sheet-note"
          value={note}
          onInput={(e) => setNote((e.target as HTMLInputElement).value)}
          placeholder="Notatka (opcjonalnie): jak podane, co zostało…"
        />
        <NotePresets value={note} onChange={setNote} />
        <div class="sheet-when">
          <button
            type="button"
            class={isNow ? 'when-chip' : 'when-chip when-chip-set'}
            onClick={() => setEditWhen((v) => !v)}
          >
            🕒 {isNow ? 'Teraz' : whenLabel} <span class="when-chip-edit">{editWhen ? 'ukryj' : 'zmień'}</span>
          </button>
          {!isNow && (
            <button type="button" class="when-reset" onClick={() => { setWhen(maxNow); setEditWhen(false); }}>
              teraz
            </button>
          )}
          {editWhen && (
            <input
              class="input when-input"
              type="datetime-local"
              value={when}
              max={maxNow}
              onClick={(e) => e.stopPropagation()}
              onInput={(e) => setWhen((e.target as HTMLInputElement).value)}
            />
          )}
        </div>
        {extrasEnabled && (
          <details class="sheet-extras">
            <summary class="sheet-extras-summary">
              🍯 Podane z czymś jeszcze?
              {extras.length > 0 && <span class="sheet-extras-count"> · wybrane: {extras.length}</span>}
            </summary>
            <p class="cat-hint">
              Dodatki (np. masło orzechowe, owoce) dostaną własną próbę w <b>tym samym wpisie</b> i
              pokażą się pod daniem w „Ostatnie”, ale <b>nie zmienią przepisu dania</b> — żadna
              kombinacja nie staje się nowym daniem.
            </p>
            <MealFoodPicker
              foods={foods!}
              categories={categories!}
              selected={extras}
              onChange={setExtras}
              onCreateFood={onCreateFood}
            />
          </details>
        )}

        {onCompose && (
          <button class="link-btn sheet-compose" onClick={onCompose}>
            {composeLabel ?? '🍲 Zjedzone z czymś jeszcze? Złóż z tego danie →'}
          </button>
        )}
        <div class="rating-grid">
          {RATINGS.map((r) => (
            <button
              key={r.v}
              class="rating-option"
              onClick={() => {
                // Untouched picker → no tried_at, so the server stamps NOW() and
                // a sheet left open for a few minutes still records the tap time.
                const ts = Number.isNaN(whenDate.getTime()) ? undefined : whenDate.toISOString();
                onSelect(r.v, note.trim(), isNow ? undefined : ts, extras);
              }}
            >
              <span class="rating-emoji">{r.emoji}</span>
              <span class="rating-label">{r.label}</span>
            </button>
          ))}
        </div>
        <button class="btn-ghost sheet-cancel" onClick={onClose}>
          Anuluj
        </button>
      </div>
    </div>
  );
}
