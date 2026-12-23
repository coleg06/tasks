/** Account-scoped IndexedDB storage. No cookies, tokens or auth responses are persisted. */
export type QueuedMutation = {
  id: string;
  kind: 'createTask' | 'patchTask' | 'createComment';
  path: string;
  method: 'POST' | 'PATCH';
  body: Record<string, unknown>;
};
let account = '';
try {
  account = localStorage.getItem('tasks:offline-account') ?? '';
} catch {
  /* No persistent storage. */
}
const memory = new Map<string, unknown>();
let database: Promise<IDBDatabase | null> | undefined;
const changed = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('offline-queue'));
};
export function setOfflineAccount(value: string) {
  account = value;
  try {
    if (value) localStorage.setItem('tasks:offline-account', value);
    else localStorage.removeItem('tasks:offline-account');
  } catch {
    /* No persistent storage. */
  }
}
export function offlineAccount() {
  return account;
}
function db() {
  database ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    try {
      const request = indexedDB.open('tasks-offline-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('data');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return database;
}
async function storage<T>(key: string, value?: T, remove = false): Promise<T | undefined> {
  const database = await db();
  if (!database) {
    if (remove) memory.delete(key);
    else if (value !== undefined) memory.set(key, value);
    return memory.get(key) as T | undefined;
  }
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(
      'data',
      value === undefined && !remove ? 'readonly' : 'readwrite',
    );
    const store = transaction.objectStore('data');
    const request = remove
      ? store.delete(key)
      : value === undefined
        ? store.get(key)
        : store.put(value, key);
    transaction.oncomplete = () =>
      resolve(value === undefined && !remove ? (request.result as T) : value);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
let serial: Promise<unknown> = Promise.resolve();
function exclusive<T>(operation: () => Promise<T>) {
  const result = serial.then(operation);
  serial = result.catch(() => {});
  return result;
}
export async function pendingMutations(scope = account) {
  return (await storage<QueuedMutation[]>(`${scope}:queue`)) ?? [];
}
export function enqueueMutation(mutation: Omit<QueuedMutation, 'id'>) {
  const scope = account;
  if (!scope) return Promise.reject(new Error('Sign in before queuing changes.'));
  const id = crypto.randomUUID();
  const item: QueuedMutation = {
    ...mutation,
    id,
    body: {
      ...(mutation.kind === 'createTask'
        ? {
            description: '',
            status: 'not_started',
            priority: null,
            effort: null,
            assigneeEmail: null,
            dueDate: null,
            taskTypes: [],
          }
        : {}),
      ...mutation.body,
      ...(mutation.kind === 'patchTask' ? {} : { mutationKey: mutation.body.mutationKey ?? id }),
    },
  };
  return exclusive(async () => {
    const queue = await pendingMutations(scope);
    queue.push(item);
    await storage(`${scope}:queue`, queue);
    changed();
    return item;
  });
}
let replay: Promise<void> | undefined;
export function replayMutations(
  send: (mutation: QueuedMutation) => Promise<unknown>,
  invalidate: () => void,
) {
  if (replay) return replay;
  const scope = account;
  replay = (async () => {
    while (scope && scope === account) {
      const item = (await pendingMutations(scope))[0];
      if (!item) break;
      await send(item); // Keep failed head in place; never overtake it.
      await exclusive(async () => {
        const queue = await pendingMutations(scope);
        await storage(
          `${scope}:queue`,
          queue.filter((entry) => entry.id !== item.id),
        );
      });
      invalidate();
      changed();
    }
  })().finally(() => {
    replay = undefined;
    changed();
  });
  return replay;
}
export async function cacheRead(path: string, value: unknown) {
  if (account) await storage(`${account}:read:${path}`, value);
}
export async function readCached<T>(path: string) {
  return account ? storage<T>(`${account}:read:${path}`) : undefined;
}
// Drop account snapshots without losing locally queued writes.
export async function clearCachedReads() {
  if (!account) return;
  const prefix = `${account}:read:`;
  for (const key of memory.keys()) if (key.startsWith(prefix)) memory.delete(key);
  const database = await db();
  if (database)
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('data', 'readwrite');
      transaction.objectStore('data').delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
}
export async function clearOfflineData() {
  setOfflineAccount('');
  await serial;
  memory.clear();
  const database = await db();
  if (database)
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('data', 'readwrite');
      transaction.objectStore('data').clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  if (typeof caches !== 'undefined')
    for (const key of await caches.keys())
      if (key.startsWith('tasks-static-')) await caches.delete(key);
  changed();
}
