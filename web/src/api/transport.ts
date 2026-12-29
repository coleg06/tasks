// The static trial substitutes this module at build time. Deployed applications always use HTTP.
export const browserDemo = false;
export function sendRequest(path: string, init: RequestInit) {
  return fetch(path, init);
}
