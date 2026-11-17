/** A traveller's legs as trips, for 差旅天数. Pure; public/js/trips.js is the page's copy of the same rule (a unit test
 * keeps the two in step). A new trip starts at each departure from home (the first leg's 出发地), unless the leg repeats
 * the one before it (same day and route: a ticket bought twice, or rebooked). A trip covers the calendar days from its
 * first departure to its last arrival; a day is counted once however many trips touch it, so `counted` is the trip's
 * days that no earlier trip already covered (a second trip on the same day counts 0), and their sum is what the
 * traveller's 差旅天数 may not exceed. */
export interface DatedLeg { start: string; end: string; from: string; to: string }

export interface Trip<T> { legs: T[]; from: string; to: string; days: number; counted: number }

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
const place = (text: string) => String(text ?? '').trim();

export function splitTrips<T extends DatedLeg>(legs: T[]): Trip<T>[] {
  const sorted = [...legs].sort((a, b) => a.start.localeCompare(b.start));
  const home = place(sorted[0]?.from ?? '');
  const trips: Trip<T>[] = [];
  sorted.forEach((leg, i) => {
    const before = sorted[i - 1];
    const repeat = Boolean(before) && before.start === leg.start && place(before.from) === place(leg.from) && place(before.to) === place(leg.to);
    if (!trips.length || (place(leg.from) === home && !repeat)) trips.push({ legs: [], from: '', to: '', days: 0, counted: 0 });
    trips[trips.length - 1].legs.push(leg);
  });
  const covered = new Set<number>();
  for (const trip of trips) {
    trip.from = trip.legs[0].start;
    trip.to = [...trip.legs.map(leg => leg.end)].sort()[trip.legs.length - 1];
    const first = dayNumber(trip.from), last = dayNumber(trip.to);
    trip.days = last - first + 1;
    for (let day = first; day <= last; day++) if (!covered.has(day)) { covered.add(day); trip.counted++; }
  }
  return trips;
}

/** The calendar days a traveller's trips cover, each day once: the most 差旅天数 the legs may hold together. */
export const coveredDays = (legs: DatedLeg[]) => splitTrips(legs).reduce((sum, trip) => sum + trip.counted, 0);
