import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EVENT_VOCABULARY,
  type EventVocabulary,
  intakeNotifyEmailsForMinistry,
  normalizeEventMinistryKey,
} from '../../shared/tenant-profile-support';
import { destinationsForMinistry } from '../../web/src/events/ministry-destinations';

const vocabulary: EventVocabulary = {
  ...DEFAULT_EVENT_VOCABULARY,
  destinationsByMinistry: {
    operations: ['North'],
    outreach: ['Online'],
    cafe: ['Café'],
  },
  intakeNotifyEmailsByMinistry: {
    'student ministry': [' Coordinator@Example.org ', 'coordinator@example.org', ''],
    cafe: ['lead@example.org'],
  },
  defaultDestination: 'North',
};

describe('event routing destinations', () => {
  it('infers known destinations without a separate destination picker', () => {
    expect(destinationsForMinistry('Operations', ['Online'], vocabulary)).toEqual(['North']);
    expect(destinationsForMinistry(' OUTREACH ', ['North'], vocabulary)).toEqual(['Online']);
    expect(destinationsForMinistry('Café', ['North'], vocabulary)).toEqual(['Café']);
  });

  it('preserves the current destination for a custom ministry', () => {
    expect(destinationsForMinistry('Community Outreach', ['North'], vocabulary)).toEqual(['North']);
  });

  it('falls back to the default destination when nothing is selected', () => {
    expect(destinationsForMinistry('Community Outreach', [], vocabulary)).toEqual(['North']);
    expect(destinationsForMinistry('Anything', [], DEFAULT_EVENT_VOCABULARY)).toEqual(['Main']);
  });

  it('resolves unique lowercase intake notification emails by normalized ministry name', () => {
    expect(normalizeEventMinistryKey('  Café  ')).toBe('cafe');
    expect(intakeNotifyEmailsForMinistry('Student Ministry', vocabulary)).toEqual([
      'coordinator@example.org',
    ]);
    expect(intakeNotifyEmailsForMinistry('  STUDENT MINISTRY ', vocabulary)).toEqual([
      'coordinator@example.org',
    ]);
    expect(intakeNotifyEmailsForMinistry('Café', vocabulary)).toEqual(['lead@example.org']);
    expect(intakeNotifyEmailsForMinistry('constructor', vocabulary)).toEqual([]);
    expect(intakeNotifyEmailsForMinistry('Operations', vocabulary)).toEqual([]);
    expect(intakeNotifyEmailsForMinistry('Student Ministry', DEFAULT_EVENT_VOCABULARY)).toEqual([]);
  });
});
