/**
 * The Clubs audition buttons (flag `clubs_forms`), apart from the forms they
 * open so the messages that carry them don't import the handlers.
 */
import { ButtonStyle, ComponentType } from "../discord/types";

export type ClubsFormAction = "propose" | "submit" | "extend" | "propose-save" | "submit-save" | "extend-save";
const ACTIONS: readonly ClubsFormAction[] = ["propose", "submit", "extend", "propose-save", "submit-save", "extend-save"];

export const EXTEND_MAX_DAYS = 30;

export const F = { subunit: "subunit", song: "song", link: "link", part: "part", video: "video", days: "days", reason: "reason" } as const;

export function clubsFormId(action: ClubsFormAction): string {
  return `clubsf|${action}`;
}

export function parseClubsFormId(customId: string): ClubsFormAction | null {
  const [prefix, action] = customId.split("|");
  return prefix === "clubsf" && ACTIONS.includes(action as ClubsFormAction) ? (action as ClubsFormAction) : null;
}

function button(label: string, action: ClubsFormAction, style: number = ButtonStyle.SECONDARY) {
  return { type: ComponentType.BUTTON, style, label, custom_id: clubsFormId(action) };
}

/** The buttons a message carries, in a row. */
export function clubsButtons(...which: ("propose" | "submit" | "extend")[]): unknown[] {
  const made = which.map((w) =>
    w === "propose"
      ? button("Propose my audition", "propose", ButtonStyle.PRIMARY)
      : w === "submit"
        ? button("Submit my video", "submit", ButtonStyle.PRIMARY)
        : button("Ask for more time", "extend"),
  );
  return [{ type: ComponentType.ACTION_ROW, components: made }];
}

