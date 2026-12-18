import { WeeklyData, WeeklyGrain } from '../api';

interface Props {
  data: WeeklyData | null;
  loading: boolean;
}

// "dziś", "wczoraj", then the weekday — the kid's local week, not the
// server's clock (the backend buckets days in Europe/Warsaw, the phone is
// usually there too).
function dayLabel(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (days <= 0) return 'dziś';
  if (days === 1) return 'wczoraj';
  const weekday = d.toLocaleDateString('pl-PL', { weekday: 'long' });
  return `${weekday} ${d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' })}`;
}

function GrainChips({ grains }: { grains: WeeklyGrain[] }) {
  if (grains.length === 0) return null;
  return (
    <div class="weekly-grains">
      <span class="weekly-grains-label">🌾 zboża:</span>
      {grains.map((g) => (
        <span class="weekly-grain-chip" key={g.name}>
          {g.name}
          {g.count > 1 ? ` ×${g.count}` : ''}
        </span>
      ))}
    </div>
  );
}

// Last-week dashboard: how many times the kid ate meat, fish and egg, and
// which grains landed on the plate on which day. Purely informational —
// counters come straight from the recorded product tries.
export function WeeklyPage({ data, loading }: Props) {
  return (
    <div class="page page-weekly">
      <div class="meals-head">
        <h2 class="page-title">📊 Tydzień</h2>
      </div>
      <p class="page-subtitle">
        Ile razy przez ostatnie 7 dni na stole było <b>mięso</b>, <b>ryby</b> i <b>jajko</b> — oraz
        jakie <b>zboża</b> jadł w które dni.
      </p>

      {loading && <p class="group-collapsed-hint">Ładowanie…</p>}

      {!loading && !data && (
        <div class="empty-state">
          <div class="empty-emoji">📊</div>
          <p>Brak danych — połącz się z internetem, żeby wczytać statystyki tygodnia.</p>
        </div>
      )}

      {data && (
        <>
          <div class="weekly-totals">
            <div class={data.totals.meat > 0 ? 'stat-chip' : 'stat-chip stat-chip-zero'}>
              <b>🍗 {data.totals.meat}×</b>
              <span>mięso</span>
            </div>
            <div class={data.totals.fish > 0 ? 'stat-chip' : 'stat-chip stat-chip-zero'}>
              <b>🐟 {data.totals.fish}×</b>
              <span>ryby</span>
            </div>
            <div class={data.totals.egg > 0 ? 'stat-chip' : 'stat-chip stat-chip-zero'}>
              <b>🥚 {data.totals.egg}×</b>
              <span>jajko</span>
            </div>
          </div>

          <section class="food-group">
            <div class="group-head">
              <div class="group-title group-title-static">🌾 Zboża w tym tygodniu</div>
              <span class="group-count">{data.totals.grains.length}</span>
            </div>
            <div class="weekly-body">
              <GrainChips grains={data.totals.grains} />
              {data.totals.grains.length === 0 && (
                <p class="group-collapsed-hint">Żadnych kasz ani płatków przez ostatnie 7 dni.</p>
              )}
            </div>
          </section>

          <section class="food-group">
            <div class="group-head">
              <div class="group-title group-title-static">📅 Dzień po dniu</div>
              <span class="group-count">{data.days.length} dni</span>
            </div>
            <div class="weekly-body">
              {[...data.days].reverse().map((d) => {
                const empty = d.meat === 0 && d.fish === 0 && d.egg === 0 && d.grains.length === 0;
                return (
                  <div class={empty ? 'weekly-day weekly-day-empty' : 'weekly-day'} key={d.date}>
                    <div class="weekly-day-head">
                      <span class="weekly-day-name">{dayLabel(d.date)}</span>
                      <span class="weekly-day-counts">
                        <span class={d.meat > 0 ? 'weekly-count' : 'weekly-count weekly-count-zero'} title="mięso">
                          🍗 {d.meat}
                        </span>
                        <span class={d.fish > 0 ? 'weekly-count' : 'weekly-count weekly-count-zero'} title="ryby">
                          🐟 {d.fish}
                        </span>
                        <span class={d.egg > 0 ? 'weekly-count' : 'weekly-count weekly-count-zero'} title="jajko">
                          🥚 {d.egg}
                        </span>
                      </span>
                    </div>
                    <GrainChips grains={d.grains} />
                    {empty && <p class="group-collapsed-hint">nic z tych grup tego dnia</p>}
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
