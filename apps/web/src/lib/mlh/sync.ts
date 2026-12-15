// Pure rules for what to copy between HackKit and MLH, and when.
import { schoolOptions } from "config/constants.ts";
import {
	SYNC_FIELDS,
	TWO_WAY_FIELDS,
	toHackkit,
	toMlh,
	type SyncField,
	type TwoWayField,
	type Values,
} from "./mapping.ts";

/** Both sides' values when each field was last in step. `mlh` is MLH's own. */
export type Snapshot = Record<
	SyncField,
	{ hackkit: string | null; mlh: string | null }
>;
export type LinkState = {
	participationID: string | null;
	participationStatus: string | null;
};

const isTwoWay = (field: SyncField): field is TwoWayField =>
	(TWO_WAY_FIELDS as readonly string[]).includes(field);
const isOut = (status: string | null) =>
	status === "canceled" || status === "rejected";

/**
 * Where to start from on the first sync. `prefill` is what HackKit's form was
 * filled with, so anything else in that field is an edit. Without a prefill,
 * both sides already had values, and differences are left alone.
 */
export function initialSnapshot(
	hackkit: Values,
	mlh: Values,
	prefill: Partial<Values> = {},
): Snapshot {
	return Object.fromEntries(
		SYNC_FIELDS.map((field) => {
			const m = mlh[field];
			const filled = prefill[field];
			// A blank on MLH looks like a HackKit edit, so it gets filled.
			if (!m) return [field, { hackkit: null, mlh: null }];
			if (!filled) return [field, { hackkit: hackkit[field], mlh: m }];
			// null makes it look changed on MLH since the form was filled.
			const unchanged = toHackkit(field, m) === filled;
			return [field, { hackkit: filled, mlh: unchanged ? m : null }];
		}),
	) as Snapshot;
}

export function reconcile(hackkit: Values, mlh: Values, snapshot: Snapshot) {
	const pull: Partial<Values> = {};
	const push: Partial<Record<TwoWayField, string>> = {};
	const next = { ...snapshot };

	for (const field of SYNC_FIELDS) {
		const h = hackkit[field];
		const m = mlh[field];
		const last = snapshot[field];
		const mapped = toHackkit(field, m);
		const mlhChanged = m !== last.mlh;
		// HackKit needs a student ID for the local university; MLH has none.
		const usable =
			mapped !== null &&
			!(field === "university" && mapped === schoolOptions[0]);

		next[field] = { hackkit: h, mlh: m };
		if (mapped === h) continue;
		if (mlhChanged && usable) {
			pull[field] = mapped;
			next[field] = { hackkit: mapped, mlh: m };
		} else if (mlhChanged && m) {
			continue; // HackKit can't hold MLH's new value, so keep both.
		} else if (
			isTwoWay(field) &&
			h !== null &&
			h !== last.hackkit &&
			toMlh(field, h)
		) {
			push[field] = h;
			// Still the old value, so a failed push is tried again.
			next[field] = { hackkit: last.hackkit, mlh: m };
		}
	}
	return { pull, push, snapshot: next };
}

export function afterPush(
	snapshot: Snapshot,
	push: Partial<Record<TwoWayField, string>>,
	mlhAfter: Values,
): Snapshot {
	const next = { ...snapshot };
	for (const field of TWO_WAY_FIELDS) {
		const pushed = push[field];
		if (pushed) next[field] = { hackkit: pushed, mlh: mlhAfter[field] };
	}
	return next;
}

/** MLH's register call revives canceled people, so only they can ask for it. */
export function decideRegistration(
	found: { status: string } | null,
	explicit: boolean,
): "register" | "keep" {
	if (!found || found.status === "invited") return "register";
	return explicit && found.status === "canceled" ? "register" : "keep";
}

export function statusEffects(
	previous: string | null,
	next: string,
	checkedIn: boolean,
) {
	const changed = previous !== next;
	return {
		clearRsvp: changed && isOut(next),
		setCheckin: changed && next === "checked_in" && !checkedIn,
		clearCheckin:
			previous === "checked_in" && next === "registered" && checkedIn,
	};
}

/** True when HackKit wrote to this row after the read from MLH began. */
export function isStale(lastSyncedAt: Date | null, readAt: Date): boolean {
	return lastSyncedAt !== null && lastSyncedAt > readAt;
}

export function needsRegistration(link: LinkState): boolean {
	return !link.participationID || link.participationStatus === "invited";
}

export function needsCheckIn(link: LinkState, checkedIn: boolean): boolean {
	return (
		checkedIn &&
		link.participationStatus !== "checked_in" &&
		!isOut(link.participationStatus)
	);
}

export function isMismatch(link: LinkState, checkedIn: boolean): boolean {
	return checkedIn && isOut(link.participationStatus);
}
