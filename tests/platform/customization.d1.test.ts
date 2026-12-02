import { describeCustomization } from './customization-scenario';
import { openWorkerdBindings } from './workerd-harness';

describeCustomization('D1 workerd', async () => {
  const b = await openWorkerdBindings();
  return { db: b.db, dispose: b.dispose };
});
