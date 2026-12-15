"use server";

import { db } from "db";
import { env } from "@/env";
import { PermissionType } from "@/lib/constants/permission";
import {
	getRoster,
	MLH_REFUSED,
	MlhError,
	type RosterRow,
} from "@/lib/mlh/api";
import {
	applyStatus,
	getMlhAuth,
	MLH_RECONNECT,
	ORGANIZER_KEY,
	syncUser,
} from "@/lib/mlh/service";
import { isMismatch, needsCheckIn, needsRegistration } from "@/lib/mlh/sync";
import { adminAction } from "@/lib/safe-action";
import { userHasPermission } from "@/lib/utils/server/admin";
import { redisAcquireLock, redisGet, redisSet } from "@/lib/utils/server/redis";

const RETRY_BATCH = 10;
const RETRY_LOCK_SECONDS = 30;
// Refused calls count toward MLH's daily limits.
// ponytail: one fixed wait; back off further if hundreds are refused at once.
const REFUSED_WAIT_MS = 30 * 60_000;

export type MlhAdminState = {
	organizer: { name: string; isMe: boolean } | null;
	organizerError: string | null;
	counts: {
		connected: number;
		notConnected: number;
		registered: number;
		checkedIn: number;
		pending: number;
		failed: number;
	};
	failures: { name: string; hackerTag: string; error: string }[];
	mismatches: { name: string; hackerTag: string; status: string }[];
	onlyOnMlh: { name: string; email: string | null; status: string }[];
};

const mlhAdminAction = adminAction.use(async ({ next, ctx }) => {
	if (!userHasPermission(ctx.user, PermissionType.MANAGE_REGISTRATION))
		throw new Error("You do not have permission to manage registration.");
	if (!env.MLH_EVENT_ID) throw new Error("MLH sync is turned off.");
	return next({ ctx: { ...ctx, eventID: env.MLH_EVENT_ID } });
});

async function loadPeople() {
	const [users, links] = await Promise.all([
		db.query.userCommonData.findMany({
			columns: {
				clerkID: true,
				firstName: true,
				lastName: true,
				email: true,
				hackerTag: true,
				checkinTimestamp: true,
			},
		}),
		db.query.mlhLinks.findMany({ columns: { profileSnapshot: false } }),
	]);
	const linkByUser = new Map(links.map((link) => [link.clerkID, link]));
	return users.map((user) => ({
		clerkID: user.clerkID,
		name: `${user.firstName} ${user.lastName}`,
		email: user.email,
		hackerTag: user.hackerTag,
		checkedIn: user.checkinTimestamp !== null,
		link: linkByUser.get(user.clerkID),
	}));
}

type Person = Awaited<ReturnType<typeof loadPeople>>[number];

const isPending = ({ link, checkedIn }: Person) =>
	!!link && (needsRegistration(link) || needsCheckIn(link, checkedIn));

/** An outage is worth retrying right away. A refusal or dead token isn't. */
const canRetry = ({ link }: Person) =>
	!(
		link?.lastError === MLH_RECONNECT ||
		link?.lastError?.startsWith(MLH_REFUSED)
	) || Date.now() - (link.lastSyncedAt?.getTime() ?? 0) > REFUSED_WAIT_MS;

export const refreshMlh = mlhAdminAction.action(
	async ({ ctx: { userId, eventID } }): Promise<MlhAdminState> => {
		const organizerID = await redisGet<string>(ORGANIZER_KEY);
		let organizerError: string | null = null;
		let roster: RosterRow[] = [];
		const readAt = new Date();
		if (organizerID) {
			try {
				roster = await getRoster(
					await getMlhAuth(organizerID),
					eventID,
				);
			} catch (error) {
				if (!(error instanceof MlhError)) throw error;
				organizerError =
					error.kind === "unauthorized"
						? "The syncing organizer needs to reconnect MLH."
						: error.message;
			}
		}

		let people = await loadPeople();
		const byParticipation = new Map(
			people.map((person) => [person.link?.participationID, person]),
		);
		for (const row of roster) {
			const person = byParticipation.get(row.id);
			if (person && person.link?.participationStatus !== row.status)
				await applyStatus(person.clerkID, row, readAt);
		}

		// This page is the only background job, so it retries what's stuck.
		if (await redisAcquireLock("mlh:retry", RETRY_LOCK_SECONDS)) {
			people = await loadPeople();
			const stuck = people
				.filter((person) => isPending(person) && canRetry(person))
				.sort(
					(a, b) =>
						(a.link?.lastSyncedAt?.getTime() ?? 0) -
						(b.link?.lastSyncedAt?.getTime() ?? 0),
				)
				.slice(0, RETRY_BATCH);
			await Promise.all(
				stuck.map(({ clerkID }) =>
					syncUser(clerkID, { force: true, profile: false }),
				),
			);
		}

		people = await loadPeople();
		const linked = people.filter((person) => person.link);
		const withStatus = (status: string) =>
			linked.filter((p) => p.link?.participationStatus === status).length;
		const participationIDs = new Set(
			linked.map((p) => p.link?.participationID),
		);
		const emails = new Set(people.map((p) => p.email.toLowerCase()));
		const organizer = people.find((p) => p.clerkID === organizerID);

		return {
			organizer: organizer
				? { name: organizer.name, isMe: organizerID === userId }
				: null,
			organizerError,
			counts: {
				connected: linked.length,
				notConnected: people.length - linked.length,
				registered: withStatus("registered"),
				checkedIn: withStatus("checked_in"),
				pending: people.filter(isPending).length,
				failed: linked.filter((p) => p.link?.lastError).length,
			},
			failures: linked.flatMap(({ name, hackerTag, link }) =>
				link?.lastError
					? [{ name, hackerTag, error: link.lastError }]
					: [],
			),
			mismatches: linked.flatMap(
				({ name, hackerTag, checkedIn, link }) =>
					link?.participationStatus && isMismatch(link, checkedIn)
						? [
								{
									name,
									hackerTag,
									status: link.participationStatus,
								},
							]
						: [],
			),
			onlyOnMlh: roster
				.filter(
					(row) =>
						["registered", "checked_in"].includes(row.status) &&
						!participationIDs.has(row.id) &&
						!emails.has(row.email?.toLowerCase() ?? ""),
				)
				.map((row) => ({
					name: [row.first_name, row.last_name]
						.filter(Boolean)
						.join(" "),
					email: row.email,
					status: row.status,
				})),
		};
	},
);

/** Door check-ins and roster reads use this person's MLH access. */
export const useMyAccountForMlh = mlhAdminAction.action(
	async ({
		ctx: { userId, eventID },
	}): Promise<{
		success: boolean;
		needsConnect: boolean;
		message?: string;
	}> => {
		try {
			await getRoster(await getMlhAuth(userId), eventID, 1);
		} catch (error) {
			if (!(error instanceof MlhError)) throw error;
			return {
				success: false,
				needsConnect: ["unauthorized", "refused"].includes(error.kind),
				message: error.message,
			};
		}
		await redisSet(ORGANIZER_KEY, userId);
		return { success: true, needsConnect: false };
	},
);
