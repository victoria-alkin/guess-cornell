// New Year's edition scoring, shared by the server (api/guess.js) and the
// admin preview. Up to 5,000 for the place and 5,000 for the year.

export const NY_MAX = 5000;
// Old photos: the exact camera spot is a best estimate, so the place is a
// little more forgiving than the daily game (full points within 40 m, half at 300 m).
export const NY_PLACE = { perfect: 40, half: 300 };
// Year: full points within 1 year of the answer (or inside its range), half at 8 years off.
export const NY_YEAR = { perfect: 1, half: 8 };
export const NY_YEAR_MIN = 1865;
export const NY_YEAR_MAX = 2026;

export const nyPlacePoints = (m) => (m <= NY_PLACE.perfect ? NY_MAX
  : Math.round(NY_MAX * Math.exp(-(m - NY_PLACE.perfect) * Math.LN2 / (NY_PLACE.half - NY_PLACE.perfect))));

export const nyYearsOff = (year, r) => Math.max(0, r.yearFrom - year, year - r.yearTo);

export const nyYearPoints = (off) => (off <= NY_YEAR.perfect ? NY_MAX
  : Math.round(NY_MAX * Math.pow(0.5, (off - NY_YEAR.perfect) / (NY_YEAR.half - NY_YEAR.perfect))));

export const isNyYear = (y) => Number.isInteger(y) && y >= NY_YEAR_MIN && y <= NY_YEAR_MAX;
