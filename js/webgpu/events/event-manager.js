const EVENTS = [
  {
    id: "fourth-of-july",
    activeRanges: [{ month: 7, dayStart: 1, dayEnd: 7 }],
    loader: () => import("./fourth-of-july/index.js"),
  },
  {
    id: "german-unity-day",
    activeRanges: [{ month: 10, dayStart: 1, dayEnd: 7 }],
    loader: () => import("./german-unity-day/index.js"),
  },
  {
    id: "advent",
    activeRanges: [{ month: 12, dayStart: 1, dayEnd: 26 }],
    loader: () => import("./advent/index.js"),
  },
  {
    id: "new-year",
    activeRanges: [
      { month: 12, dayStart: 30, dayEnd: 31 },
      { month: 1, dayStart: 1, dayEnd: 1 },
    ],
    loader: () => import("./new-year/index.js"),
  },
  /*{
    id: "world-cup-2026",
    activeRanges: [
      { month: 6, dayStart: 11, dayEnd: 30 },
      { month: 7, dayStart: 1, dayEnd: 19 },
    ],
    loader: () => import("./world-cup/index.js"),
  },*/
]

function isEventActive(event, date) {
  const month = date.getMonth() + 1
  const day = date.getDate()
  return event.activeRanges.some(r => r.month === month && day >= r.dayStart && day <= r.dayEnd)
}

export async function loadActiveModules(gpu, renderAPI) {
  const today = new Date()
  const active = EVENTS.filter(e => isEventActive(e, today))
  const modules = await Promise.all(
    active.map(async e => {
      const { default: EventClass } = await e.loader()
      const mod = new EventClass()
      mod.id = e.id
      await mod.init(gpu, renderAPI)
      return mod
    })
  )
  return modules
}
