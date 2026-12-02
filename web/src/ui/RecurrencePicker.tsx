import { useState } from 'react';
import {
  formatRecurrenceSummary,
  parseRecurrencePhrase,
  type RecurrenceRule,
} from '../../../shared/recurrence';

export function RecurrencePicker({
  value,
  onChange,
  disabled = false,
}: {
  value: RecurrenceRule | null;
  onChange: (value: RecurrenceRule | null) => void;
  disabled?: boolean;
}) {
  const [custom, setCustom] = useState(false);
  const [phrase, setPhrase] = useState('');
  const parsed = parseRecurrencePhrase(phrase);
  function preset(name: string) {
    setCustom(name === 'custom');
    if (name !== 'custom') {
      const rule = parseRecurrencePhrase(name);
      onChange(
        rule
          ? { ...rule, mode: value?.mode ?? 'scheduled', untilDate: value?.untilDate ?? null }
          : null,
      );
    }
  }
  const selectedPreset = custom
    ? 'custom'
    : value
      ? value.interval !== 1 || value.nthWeekday || value.dayOfMonth
        ? 'custom'
        : value.weekdays
          ? value.weekdays.join() === '1,2,3,4,5'
            ? 'every weekday'
            : 'custom'
          : `every ${{ daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[value.frequency]}`
      : '';
  return (
    <fieldset className="recurrence-picker" disabled={disabled}>
      <legend>Repeat</legend>
      <select aria-label="Repeat" value={selectedPreset} onChange={(e) => preset(e.target.value)}>
        <option value="">No repeat</option>
        <option value="every day">Daily</option>
        <option value="every weekday">Weekdays</option>
        <option value="every week">Weekly</option>
        <option value="every month">Monthly</option>
        <option value="every year">Yearly</option>
        <option value="custom">Custom…</option>
      </select>
      {selectedPreset === 'custom' ? (
        <>
          <label>
            Phrase
            <input
              value={phrase}
              placeholder="every 3 days"
              onChange={(e) => setPhrase(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={!parsed}
            onClick={() => parsed && onChange({ ...parsed, untilDate: value?.untilDate ?? null })}
          >
            Apply phrase
          </button>
          <label>
            Frequency
            <select
              value={value?.frequency ?? 'daily'}
              onChange={(e) =>
                onChange({
                  frequency: e.target.value as RecurrenceRule['frequency'],
                  interval: value?.interval ?? 1,
                  mode: value?.mode ?? 'scheduled',
                  untilDate: value?.untilDate ?? null,
                })
              }
            >
              {['daily', 'weekly', 'monthly', 'yearly'].map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <label>
            Every
            <input
              aria-label="Repeat interval"
              type="number"
              min="1"
              max="365"
              value={value?.interval ?? 1}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isInteger(n) && n >= 1 && n <= 365)
                  onChange({
                    ...value,
                    frequency: value?.frequency ?? 'daily',
                    mode: value?.mode ?? 'scheduled',
                    interval: n,
                  });
              }}
            />
          </label>
          {value?.frequency === 'weekly' ? (
            <div>
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, i) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    checked={value.weekdays?.includes(i) ?? false}
                    onChange={(e) => {
                      const days = e.target.checked
                        ? [...(value.weekdays ?? []), i].sort()
                        : (value.weekdays ?? []).filter((d) => d !== i);
                      onChange({ ...value, weekdays: days.length ? days : undefined });
                    }}
                  />
                  {day}
                </label>
              ))}
            </div>
          ) : null}
          {value && ['monthly', 'yearly'].includes(value.frequency) ? (
            <>
              <label>
                Day of month
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={value.dayOfMonth ?? ''}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (n >= 1 && n <= 31)
                      onChange({ ...value, dayOfMonth: n, nthWeekday: undefined });
                  }}
                />
              </label>
              <label>
                Week of month
                <select
                  aria-label="Week of month"
                  value={value.nthWeekday?.nth ?? ''}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      dayOfMonth: undefined,
                      nthWeekday: e.target.value
                        ? {
                            nth: Number(e.target.value) as 1 | 2 | 3 | 4 | -1,
                            weekday: value.nthWeekday?.weekday ?? 1,
                          }
                        : undefined,
                    })
                  }
                >
                  <option value="">Day number</option>
                  {[1, 2, 3, 4, -1].map((n) => (
                    <option value={n} key={n}>
                      {n === -1 ? 'Last' : n}
                    </option>
                  ))}
                </select>
              </label>
              {value.nthWeekday ? (
                <label>
                  Weekday
                  <select
                    value={value.nthWeekday.weekday}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        nthWeekday: {
                          nth: value.nthWeekday?.nth ?? 1,
                          weekday: Number(e.target.value),
                        },
                      })
                    }
                  >
                    {[
                      'Sunday',
                      'Monday',
                      'Tuesday',
                      'Wednesday',
                      'Thursday',
                      'Friday',
                      'Saturday',
                    ].map((d, i) => (
                      <option key={d} value={i}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
      {value ? (
        <>
          <label>
            Repeat from
            <select
              aria-label="Repeat from"
              value={value.mode}
              onChange={(e) =>
                onChange({ ...value, mode: e.target.value as RecurrenceRule['mode'] })
              }
            >
              <option value="scheduled">Scheduled date</option>
              <option value="after_completion">After completion</option>
            </select>
          </label>
          <label>
            End date
            <input
              aria-label="Repeat end date"
              type="date"
              value={value.untilDate ?? ''}
              onChange={(e) => onChange({ ...value, untilDate: e.target.value || null })}
            />
          </label>
          <small>{formatRecurrenceSummary(value)}</small>
        </>
      ) : null}
    </fieldset>
  );
}
