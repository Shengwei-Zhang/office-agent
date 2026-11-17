/** The page's copy of src/domain/trips.ts (a unit test keeps the two in step): a traveller's legs as trips. A new trip
 * starts at each departure from home (the first leg's 出发地), unless the leg repeats the one before it (same day and
 * route). A trip covers its first departure to its last arrival; a day is counted once however many trips touch it
 * (`counted`), and their sum is the most 差旅天数 the legs may hold together. Legs are the page's {startDate, arriveDate,
 * startAddress, arriveAddress}. */
const dayNumber = date => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
const place = text => String(text ?? '').trim();

export function splitTrips(legs) {
  const sorted = [...legs].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const home = place(sorted[0]?.startAddress);
  const trips = [];
  sorted.forEach((leg, i) => {
    const before = sorted[i - 1];
    const repeat = Boolean(before) && before.startDate === leg.startDate && place(before.startAddress) === place(leg.startAddress)
      && place(before.arriveAddress) === place(leg.arriveAddress);
    if (!trips.length || (place(leg.startAddress) === home && !repeat)) trips.push({ legs: [], from: '', to: '', days: 0, counted: 0 });
    trips.at(-1).legs.push(leg);
  });
  const covered = new Set();
  for (const trip of trips) {
    trip.from = trip.legs[0].startDate;
    trip.to = [...trip.legs.map(leg => leg.arriveDate)].sort().at(-1);
    const first = dayNumber(trip.from), last = dayNumber(trip.to);
    trip.days = last - first + 1;
    for (let day = first; day <= last; day++) if (!covered.has(day)) { covered.add(day); trip.counted++; }
  }
  return trips;
}

export const coveredDays = legs => splitTrips(legs).reduce((sum, trip) => sum + trip.counted, 0);
