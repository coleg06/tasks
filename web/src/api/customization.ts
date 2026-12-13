import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { tenantProfile } from '../../../shared/tenant-profile';
import { request } from './client';
export type Label = {
  id: number;
  name: string;
  slug: string;
  color: string | null;
  workspaceKey: string;
  ownerUserId: number | null;
};
export type SavedFilter = {
  key: string;
  name: string;
  query: string;
  color: string | null;
  isFavorite: boolean | number;
  sortOrder: number;
};
export async function customizationRequest<T>(
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  return request<T>(`/api/${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
export function useLabels() {
  return useQuery({
    queryKey: ['labels'],
    enabled: tenantProfile.tasks.apiMode === 'legacy',
    queryFn: () => customizationRequest<{ labels: Label[] }>('labels').then((r) => r.labels),
  });
}
export function useSavedFilters() {
  return useQuery({
    queryKey: ['saved-filters'],
    enabled: tenantProfile.tasks.apiMode === 'legacy',
    queryFn: () =>
      customizationRequest<{ filters: SavedFilter[] }>('saved-filters').then((r) => r.filters),
  });
}
export function useCustomizationMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body?: unknown }) =>
      customizationRequest(path, method, body),
    onSuccess: () => {
      for (const key of [
        'labels',
        'saved-filters',
        'projects',
        'archived-projects',
        'tasks',
        'task',
      ])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
}

export function useArchivedProjects() {
  return useQuery({
    queryKey: ['archived-projects'],
    queryFn: () =>
      customizationRequest<{ projects: { key: string; name: string }[] }>('projects/archived').then(
        (r) => r.projects,
      ),
  });
}
