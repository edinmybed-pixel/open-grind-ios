// Adapt the existing Needs Reply and conversation cache data for the inbox.
import { latestDirection, type Direction, type ReplyMessage } from "./peach-needs-reply.ts";
import type { ThreadState } from "./peach-unified-inbox.ts";

export const STATE_LABELS: Record<ThreadState, string> = {
	unread_by_me: "Unread",
	your_turn: "Your turn",
	sent_seen: "✓✓ Seen",
	sent_unread: "✓ Sent",
	sent_unknown: "Sent",
	done: "Done",
};

export function grindrDirection(
	row: { id: string; activity: number; participants: readonly number[] },
	ourProfileId: number,
	checked: { activity: number; direction: Direction } | undefined,
	messages: readonly ReplyMessage[],
): boolean | null {
	const cached = latestDirection(row, ourProfileId, messages);
	const direction = cached === "unknown" && checked?.activity === row.activity ? checked.direction : cached;
	return direction === "unknown" ? null : direction === "outgoing";
}
