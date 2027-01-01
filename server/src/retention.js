// Weekly retention: of the people who signed up in a given week, how many
// completed a quest in each week that followed.
//
// Rows group people by the calendar week (Monday to Sunday) they signed up in.
// Columns count each person's own weeks: week 1 is their sign-up day and the
// next 6 days, week 2 the 7 days after that. With calendar columns, someone
// who signs up on a Sunday would have a first week of one day.

import { addDays, dayDiff, todayKey, weekStart } from './engine/recommend.js';

export const RETENTION_WEEKS = 12; // columns
export const RETENTION_COHORTS = 26; // rows: about half a year of sign-ups
export const TEST_WEEK = 4; // the week the summary reports on

/** Sign-ups before this day are left out. */
export const retentionSince = (now) => addDays(weekStart(todayKey(now)), -7 * (RETENTION_COHORTS - 1));

/**
 * `people`: [{ createdAt, timeZone, invited, days }], where `days` are the
 * local days with a completed quest.
 */
export function buildRetention(people, now) {
  const cohorts = new Map();
  const test = { week: TEST_WEEK, finished: 0, active: 0 };
  const since = retentionSince(now);
  for (const p of people) {
    const signedUp = todayKey(new Date(p.createdAt), p.timeZone);
    const age = Math.max(0, dayDiff(signedUp, todayKey(now, p.timeZone)));
    // A later move to a time zone further west can put a first-day completion
    // on the day before sign-up. It still belongs to week 1.
    const active = new Set(p.days.map((d) => Math.floor(Math.max(0, dayDiff(signedUp, d)) / 7)));

    const week = weekStart(signedUp);
    if (week < since) continue; // the local date can be a day before the UTC one
    if (!cohorts.has(week)) cohorts.set(week, { week, people: 0, invited: 0, weeks: [] });
    const c = cohorts.get(week);
    c.people++;
    if (p.invited) c.invited++;
    for (let i = 0; i < RETENTION_WEEKS && i * 7 <= age; i++) {
      c.weeks[i] ??= { active: 0, finished: 0 };
      if (active.has(i)) c.weeks[i].active++;
      if (age >= (i + 1) * 7) c.weeks[i].finished++;
    }
    if (age >= TEST_WEEK * 7) {
      test.finished++;
      if (active.has(TEST_WEEK - 1)) test.active++;
    }
  }
  const rows = [...cohorts.values()].sort((a, b) => b.week.localeCompare(a.week));
  return {
    since,
    people: rows.reduce((n, c) => n + c.people, 0),
    invited: rows.reduce((n, c) => n + c.invited, 0),
    test,
    cohorts: rows.map((c) => ({
      ...c,
      // `complete` is false while the week is still running for someone in the row.
      weeks: c.weeks.map((w) => ({ active: w.active, complete: w.finished === c.people })),
    })),
  };
}
