// Starts the page's clock at local noon on `isoDate` (YYYY-MM-DD) and lets it run from there, so everything
// date-driven (sun path, season, moon phase, calendar events) renders as on that day.
// Call before page.goto(): the scene reads the date while its modules load.
export async function startPageClockOn(page, isoDate) {
  await page.evaluateOnNewDocument(startTime => {
    const RealDate = Date
    const offsetMs = new RealDate(startTime).getTime() - RealDate.now()
    globalThis.Date = class extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [RealDate.now() + offsetMs]))
      }
      static now() {
        return RealDate.now() + offsetMs
      }
    }
  }, `${isoDate}T12:00:00`)
}
