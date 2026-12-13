// Quick note presets — one tap fills/cycles the note in the rating sheet
// and the add-food form.
//
// Try presets describe this particular serving (how it was served, how the kid
// handled it), never *what* was added: additions are picked as extras in the
// meal sheet, and the time has its own "when" option. Product notes are about
// the food itself (how it should be served), hence the second, shorter list.
export const NOTE_PRESETS = [
  'słoiczek',
  'papka',
  'mus',
  'całe',
  'w kawałkach',
  'z łyżeczki',
  'zostawił',
  'wypluł',
];

export const FOOD_NOTE_PRESETS = [
  'papka',
  'mus',
  'w kawałkach',
  'całe',
  'słoiczek',
  'podawać letnie',
];

interface Props {
  value: string;
  onChange: (v: string) => void;
  /** Defaults to the try-note presets; the add-food form passes product ones. */
  presets?: string[];
}

export function NotePresets({ value, onChange, presets = NOTE_PRESETS }: Props) {
  return (
    <div class="note-presets">
      {presets.filter((p) => p !== value).map((p) => (
        <button key={p} type="button" class="chip chip-sm" onClick={() => onChange(p)}>
          {p}
        </button>
      ))}
    </div>
  );
}
