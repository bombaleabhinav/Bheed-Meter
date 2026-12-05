import type { DoorState, Level, LocalizedText, SnapshotCoach } from "@/lib/schemas";

export const CROWDED_STANDING_THRESHOLD = 6;
const CROWDED_LEVELS: Level[] = ["high", "crush"];

export interface RecommendationCore {
  coach_no: number;
  door_id: string;
  door_index: number;
  free_seats_near: number;
  reason: LocalizedText;
  /** true when the control room chose this coach (and it isn't the automatic best). */
  pinned?: boolean;
}

const DEVANAGARI_DIGITS = ["०", "१", "२", "३", "४", "५", "६", "७", "८", "९"];
export function marathiDigits(n: number | string): string {
  return String(n).replace(/\d/g, (d) => DEVANAGARI_DIGITS[Number(d)]);
}

/** Template reason in all three languages (Gemini can replace it later). */
export function templateReason(coach_no: number, door_index: number, free: number): LocalizedText {
  if (free <= 0) {
    return {
      en: `Coach ${coach_no} is the least crowded; Door ${door_index} has the most room to stand.`,
      mr: `डबा ${marathiDigits(coach_no)} मध्ये सर्वात कमी गर्दी आहे; दरवाजा ${marathiDigits(door_index)} जवळ उभे राहण्यास जागा आहे.`,
      hi: `डिब्बा ${coach_no} में सबसे कम भीड़ है; दरवाज़ा ${door_index} के पास खड़े होने की जगह है।`,
    };
  }
  return {
    en: `Coach ${coach_no} has the most free seats, closest to Door ${door_index}.`,
    mr: `डबा ${marathiDigits(coach_no)} मध्ये सर्वाधिक रिकाम्या जागा आहेत, दरवाजा ${marathiDigits(door_index)} जवळ.`,
    hi: `डिब्बा ${coach_no} में सबसे ज़्यादा खाली सीटें हैं, दरवाज़ा ${door_index} के पास।`,
  };
}

/** Reason when the control room sends riders to a coach that isn't the automatic best. */
export function pinnedReason(coach_no: number, door_index: number, free: number): LocalizedText {
  if (free <= 0) {
    return {
      en: `The control room is directing riders to Coach ${coach_no}; Door ${door_index} has the most room to stand.`,
      mr: `नियंत्रण कक्ष प्रवाशांना डबा ${marathiDigits(coach_no)} कडे पाठवत आहे; दरवाजा ${marathiDigits(door_index)} जवळ उभे राहण्यास जागा आहे.`,
      hi: `कंट्रोल रूम यात्रियों को डिब्बा ${coach_no} की ओर भेज रहा है; दरवाज़ा ${door_index} के पास खड़े होने की जगह है।`,
    };
  }
  return {
    en: `The control room is directing riders to Coach ${coach_no}; Door ${door_index} has ${free} free seats nearby.`,
    mr: `नियंत्रण कक्ष प्रवाशांना डबा ${marathiDigits(coach_no)} कडे पाठवत आहे; दरवाजा ${marathiDigits(door_index)} जवळ ${marathiDigits(free)} जागा रिकाम्या आहेत.`,
    hi: `कंट्रोल रूम यात्रियों को डिब्बा ${coach_no} की ओर भेज रहा है; दरवाज़ा ${door_index} के पास ${free} सीटें खाली हैं।`,
  };
}

/**
 * Pick the best coach + door for boarding.
 * 1. Coach with the most free seats; tie-break on lowest load_pct.
 *    `coachNo` (the control room's pick) overrides this step when that coach exists.
 * 2. Within it, door with most free_seats_near; tie-break on lowest standing_near.
 */
export function recommend(coaches: SnapshotCoach[], opts: { coachNo?: number | null } = {}): RecommendationCore | null {
  const withDoors = coaches.filter((c) => c.doors.length > 0);
  if (withDoors.length === 0) return null;

  const best = [...withDoors].sort(
    (a, b) => b.seats_free - a.seats_free || a.load_pct - b.load_pct || a.coach_no - b.coach_no,
  )[0];
  const chosen = opts.coachNo != null ? withDoors.find((c) => c.coach_no === opts.coachNo) : undefined;
  const coach = chosen ?? best;
  const pinned = coach.coach_no !== best.coach_no;

  const door = [...coach.doors].sort(
    (a, b) => b.free_seats_near - a.free_seats_near || a.standing_near - b.standing_near || a.index - b.index,
  )[0];

  return {
    coach_no: coach.coach_no,
    door_id: door.door_id,
    door_index: door.index,
    free_seats_near: door.free_seats_near,
    reason: (pinned ? pinnedReason : templateReason)(coach.coach_no, door.index, door.free_seats_near),
    ...(pinned ? { pinned: true } : {}),
  };
}

/** A door is crowded if ≥6 people stand near it or its coach is high/crush. */
export function isDoorCrowded(coach: Pick<SnapshotCoach, "level">, standingNear: number): boolean {
  return standingNear >= CROWDED_STANDING_THRESHOLD || CROWDED_LEVELS.includes(coach.level);
}

/**
 * Door colour, one rule for every screen:
 * green "recommended" = the door to board; red "crowded" = ≥6 standing nearby or coach high/crush;
 * yellow "standing" = everything else — not crowded, so there is room to stand.
 */
export function doorStatus(
  coach: Pick<SnapshotCoach, "level">,
  door: { door_id: string; standing_near: number },
  recommendedDoorId: string | null | undefined,
): DoorState {
  if (recommendedDoorId && recommendedDoorId === door.door_id) return "recommended";
  return isDoorCrowded(coach, door.standing_near) ? "crowded" : "standing";
}

export function doorStates(coach: SnapshotCoach, rec: Pick<RecommendationCore, "door_id"> | null): Array<{
  door_id: string;
  index: number;
  status: DoorState;
}> {
  return coach.doors.map((d) => ({ door_id: d.door_id, index: d.index, status: doorStatus(coach, d, rec?.door_id) }));
}
