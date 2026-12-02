// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import * as api from '../../web/src/api/client';
import { TaskAttachments } from '../../web/src/tasks/TaskAttachments';

describe('task attachment controls', () => {
  for (const canEdit of [false, true]) {
    it(`renders safe links and ${canEdit ? 'editable' : 'read only'} controls`, async () => {
      const container = document.createElement('div');
      const root = createRoot(container);
      const remove = vi.spyOn(api, 'deleteAttachment').mockResolvedValue(undefined);
      const upload = vi.spyOn(api, 'uploadAttachment').mockResolvedValue({});
      await act(async () =>
        root.render(
          createElement(
            QueryClientProvider,
            { client: new QueryClient() },
            createElement(TaskAttachments, {
              taskKey: 'task',
              canEdit,
              attachments: [
                {
                  key: 'key',
                  filename: '<script>.txt',
                  contentType: 'text/plain',
                  sizeBytes: 1024,
                },
              ],
            }),
          ),
        ),
      );
      expect(container.querySelector('script')).toBeNull();
      expect(container.querySelector('a')?.getAttribute('href')).toBe(
        '/api/tasks/task/attachments/key/download',
      );
      expect(container.textContent).toContain('1.0 KB');
      expect(container.querySelector('input') !== null).toBe(canEdit);
      if (canEdit) {
        const dropzone = container.querySelector('.attachment-dropzone');
        const drop = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(drop, 'dataTransfer', {
          value: { files: [new File(['hi'], 'hi.txt', { type: 'text/plain' })] },
        });
        await act(async () => {
          dropzone?.dispatchEvent(drop);
        });
        expect(upload).toHaveBeenCalledOnce();
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[aria-label="Delete <script>.txt"]')?.click();
        });
        expect(remove).toHaveBeenCalledWith('task', 'key');
      }
      act(() => root.unmount());
      vi.restoreAllMocks();
    });
  }
});
