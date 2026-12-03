// Runway modes (R11). Runway is balance divided by the trailing 24-hour net burn.
// Each pair of enter/leave thresholds is apart on purpose: the gap is hysteresis,
// so a runway hovering near a line does not flap between modes.
//
//   Healthy    enter > 16 days            leave < 14 days
//   Lean       3 to 14 days               leave > 16 or < 3
//   Survival   enter < 3 days             leave > 4 days
//   Hibernate  balance < 1 day fixed cost leave > 2 days fixed cost
//
// Thresholds from docs/planning/Preflight — Plan & Requirements.md, "Adaptive policy".
// These functions are pure; policy.ts adds the 15-minute hold and the books.

export type Mode = "healthy" | "lean" | "survival" | "hibernate";

export const HEALTHY_ENTER_DAYS = 16;
export const HEALTHY_LEAVE_DAYS = 14;
export const SURVIVAL_ENTER_DAYS = 3;
export const SURVIVAL_LEAVE_DAYS = 4;

/** Days of runway. Infinity when net burn is zero or negative: the agent earns more than it spends. */
export function runwayDays(balanceUsdMicro: number, netBurn24hUsdMicro: number): number {
  if (netBurn24hUsdMicro <= 0) return Infinity;
  return Math.max(0, balanceUsdMicro) / netBurn24hUsdMicro;
}

/** The mode for a runway with no prior mode: the conservative side of each gap. */
function freshMode(runway: number): Mode {
  if (runway < SURVIVAL_ENTER_DAYS) return "survival";
  if (runway <= HEALTHY_ENTER_DAYS) return "lean";
  return "healthy";
}

/**
 * The mode the agent should be in, given where it is now. `current` is null at
 * first start. Hibernate is judged on balance against fixed costs, not on runway.
 */
export function nextMode(current: Mode | null, balanceUsdMicro: number, runway: number, fixedUsdMicroPerDay: number): Mode {
  if (current === "hibernate") {
    return balanceUsdMicro > 2 * fixedUsdMicroPerDay ? freshMode(runway) : "hibernate";
  }
  if (balanceUsdMicro < fixedUsdMicroPerDay) return "hibernate";
  switch (current) {
    case null:
      return freshMode(runway);
    case "healthy":
      if (runway < SURVIVAL_ENTER_DAYS) return "survival";
      return runway < HEALTHY_LEAVE_DAYS ? "lean" : "healthy";
    case "lean":
      if (runway > HEALTHY_ENTER_DAYS) return "healthy";
      return runway < SURVIVAL_ENTER_DAYS ? "survival" : "lean";
    case "survival":
      if (runway > HEALTHY_ENTER_DAYS) return "healthy";
      return runway > SURVIVAL_LEAVE_DAYS ? "lean" : "survival";
  }
}
