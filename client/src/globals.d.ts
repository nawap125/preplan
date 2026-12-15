declare module "*.css";

// SunCalc 1.9.0 ships no TypeScript types. This is the small surface
// Preplan uses: sunlight times for a date at a coordinate. Times can be
// Invalid Date during polar day/night; callers must check.
declare module "suncalc" {
  export interface SunTimes {
    dawn: Date;
    sunrise: Date;
    solarNoon: Date;
    sunset: Date;
    dusk: Date;
  }
  const SunCalc: {
    getTimes(date: Date, latitude: number, longitude: number, height?: number): SunTimes;
  };
  export default SunCalc;
}
