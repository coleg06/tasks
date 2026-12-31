import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '../api/client';

type Subscription = { subscription_key: string; channel: string; device_label: string };
export function PushSubscriptions() {
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ['push-subscriptions'],
    queryFn: () => request<{ subscriptions: Subscription[] }>('/api/account/push-subscriptions'),
  });
  const register = useMutation({
    mutationFn: async () => {
      if (!('serviceWorker' in navigator)) throw new Error('Push unavailable');
      const worker = await navigator.serviceWorker.getRegistration();
      const subscription = await worker?.pushManager.getSubscription();
      if (!subscription) throw new Error('No browser push subscription');
      const value = subscription.toJSON();
      return request('/api/account/push-subscriptions', {
        method: 'POST',
        body: JSON.stringify({
          channel: 'web_push',
          endpoint: value.endpoint,
          keys: value.keys,
          deviceLabel: 'This browser',
        }),
      });
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['push-subscriptions'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (subscriptionKey: string) =>
      request('/api/account/push-subscriptions', {
        method: 'DELETE',
        body: JSON.stringify({ subscriptionKey }),
      }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['push-subscriptions'] });
    },
  });
  return (
    <section>
      <h3>Push subscriptions</h3>
      <button
        className="button-quiet"
        type="button"
        disabled={register.isPending}
        onClick={() => register.mutate()}
      >
        Register existing browser subscription
      </button>
      {register.isError ? (
        <p role="alert">
          No browser subscription available. A configured push client must register this device
          first.
        </p>
      ) : null}
      <p>Device registrations are supported. Direct push delivery is not enabled.</p>
      {query.isError || revoke.isError ? (
        <p role="alert">Could not load or revoke subscriptions.</p>
      ) : null}
      {query.data?.subscriptions.length === 0 ? <p>No registered devices.</p> : null}
      {query.data?.subscriptions.map((subscription) => (
        <div key={subscription.subscription_key}>
          {subscription.device_label || subscription.channel}
          <button
            className="button-danger"
            type="button"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate(subscription.subscription_key)}
          >
            Revoke device
          </button>
        </div>
      ))}
    </section>
  );
}
