// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RecurrenceRule } from '../../shared/recurrence';
import { RecurrencePicker } from '../../web/src/ui/RecurrencePicker';

let container: HTMLDivElement;
let root: Root;
const changed = vi.fn();
function Harness({ initial = null }: { initial?: RecurrenceRule | null }) {
  const [value, setValue] = useState(initial);
  return createElement(RecurrencePicker, {
    value,
    onChange: (next) => {
      changed(next);
      setValue(next);
    },
  });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  changed.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
function select(label: string, value: string) {
  const field = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  if (!field) throw new Error(`Missing ${label}`);
  act(() => {
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
it('saves presets, completion mode and removes recurrence', () => {
  act(() => root.render(createElement(Harness)));
  select('Repeat', 'every weekday');
  expect(changed).toHaveBeenLastCalledWith({
    frequency: 'weekly',
    interval: 1,
    weekdays: [1, 2, 3, 4, 5],
    mode: 'scheduled',
    untilDate: null,
  });
  select('Repeat from', 'after_completion');
  expect(changed.mock.lastCall?.[0].mode).toBe('after_completion');
  select('Repeat', '');
  expect(changed).toHaveBeenLastCalledWith(null);
});
it('opens persisted custom selectors and changes ordinal weekdays', () => {
  act(() =>
    root.render(
      createElement(Harness, {
        initial: { frequency: 'monthly', interval: 2, mode: 'scheduled', dayOfMonth: 31 },
      }),
    ),
  );
  expect(container.textContent).toContain('Day of month');
  select('Week of month', '-1');
  expect(changed.mock.lastCall?.[0]).toMatchObject({
    frequency: 'monthly',
    interval: 2,
    nthWeekday: { nth: -1, weekday: 1 },
  });
  expect(changed.mock.lastCall?.[0].dayOfMonth).toBeUndefined();
});
