// Where each inbox chat stands, for the colored edge and the small label on its row. Pure, so it can be tested.
import { latestDirection, type Direction, type ReplyMessage } from "./peach-needs-reply.ts";

/** unread: he wrote and you haven't opened it. turn: he wrote, you read it. seen / sent: you wrote last. */
export type RowState = "unread" | "turn" | "seen" | "sent" | null;

export const STATE_LABELS: Record<Exclude<RowState, null | "unread">, string> = {
	turn: "Your turn",
	seen: "✓✓ Seen",
	sent: "✓ Sent",
};

/** Sniffies shows no read receipts, so a chat you wrote last is only ever "Sent". */
export function sniffiesState(row: { unread: number; mine: boolean }): RowState {
	if (row.unread > 0) return "unread";
	return row.mine ? "sent" : "turn";
}

/**
 * Grindr's inbox doesn't say who wrote last. This uses what is already here: the Needs Reply check if it ran,
 * then the messages of a chat opened this session. Nothing is fetched. Unknown leaves the row as it was.
 */
export function grindrState({
	id,
	unread,
	activity,
	participants,
	ourProfileId,
	checked,
	cached,
}: {
	id: string;
	unread: number;
	activity: number;
	participants: readonly number[];
	ourProfileId: number;
	checked?: { activity: number; direction: Direction } | undefined;
	cached?: { messages: readonly ReplyMessage[]; lastReadTimestamp: number | null } | undefined;
}): RowState {
	if (unread > 0) return "unread";
	const row = { id, activity, participants };
	let direction: Direction = checked?.activity === activity ? checked.direction : "unknown";
	if (direction === "unknown" && cached) direction = latestDirection(row, ourProfileId, cached.messages);
	if (direction === "incoming") return "turn";
	if (direction !== "outgoing") return null;
	const newest = Math.max(
		...(cached?.messages ?? []).filter((message) => message.conversationId === id).map((message) => message.timestamp),
	);
	// The same test the chat itself uses for its read mark on your last message.
	const read = cached?.lastReadTimestamp;
	return typeof read === "number" && Number.isFinite(newest) && read >= newest && newest >= activity ? "seen" : "sent";
}
