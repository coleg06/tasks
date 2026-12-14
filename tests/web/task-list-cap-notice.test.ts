// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import {
  LEGACY_TASK_LIST_CAP,
  TaskListCapNotice,
  taskListMayBeCapped,
} from '../../web/src/tasks/TaskListCapNotice';

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('flags only legacy lists that reached the route cap', () => {
  expect(taskListMayBeCapped(LEGACY_TASK_LIST_CAP - 1, 'legacy')).toBe(false);
  expect(taskListMayBeCapped(LEGACY_TASK_LIST_CAP, 'legacy')).toBe(true);
});

it('never flags portable lists, which load every cursor page', () => {
  expect(taskListMayBeCapped(LEGACY_TASK_LIST_CAP, 'portable')).toBe(false);
  expect(taskListMayBeCapped(1105, 'portable')).toBe(false);
});

it('offers project and search narrowing', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onProjectChange = vi.fn();
  const onSearch = vi.fn();
  await act(async () => {
    root.render(
      createElement(TaskListCapNotice, {
        projects: [
          { key: 'OPS', name: 'Operations' },
          { key: 'WEB', name: 'Website' },
        ],
        project: undefined,
        onProjectChange,
        onSearch,
      }),
    );
  });
  const notice = document.querySelector('.tasks-cap-notice');
  expect(notice?.getAttribute('role')).toBe('status');
  expect(notice?.textContent).toContain(`Showing the first ${LEGACY_TASK_LIST_CAP} tasks.`);

  const select = document.querySelector('select') as HTMLSelectElement;
  await act(async () => {
    select.value = 'WEB';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onProjectChange).toHaveBeenCalledWith('WEB');
  await act(async () => {
    select.value = '';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onProjectChange).toHaveBeenLastCalledWith(undefined);

  await act(async () => (document.querySelector('button') as HTMLButtonElement).click());
  expect(onSearch).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
