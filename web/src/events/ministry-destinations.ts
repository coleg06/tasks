import { tenantProfile } from '../../../shared/tenant-profile';
import {
  type EventVocabulary,
  normalizeEventMinistryKey,
  tenantEventVocabulary,
} from '../../../shared/tenant-profile-support';

/** Destinations preselected for a ministry; unknown ministries keep the current selection. */
export function destinationsForMinistry(
  ministry: string,
  current: string[],
  vocabulary: EventVocabulary = tenantEventVocabulary(tenantProfile),
) {
  const mapped = vocabulary.destinationsByMinistry[normalizeEventMinistryKey(ministry)];
  if (mapped) return [...mapped];
  return current.length ? current : [vocabulary.defaultDestination];
}
