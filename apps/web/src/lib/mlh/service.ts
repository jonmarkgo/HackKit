import "server-only";
import { isDeepStrictEqual } from "node:util";
import { clerkClient } from "@clerk/nextjs/server";
import { and, db, eq, exists, isNull, lte, or } from "db";
import { mlhLinks, userCommonData, userHackerData } from "db/schema";
import { env } from "@/env";
import { NOT_LOCAL_SCHOOL } from "@/lib/constants";
import { redisGet } from "@/lib/utils/server/redis";
import {
	checkIn,
	findParticipation,
	getMe,
	MlhError,
	register,
	updateMe,
	type Auth,
} from "./api.ts";
import {
	buildMlhPatch,
	buildPrefill,
	normalizeGender,
	readMlh,
	type MlhUser,
	type Prefill,
	type Values,
} from "./mapping.ts";
import {
	afterPush,
	decideRegistration,
	initialSnapshot,
	isStale,
	needsCheckIn,
	needsRegistration,
	reconcile,
	statusEffects,
	type Snapshot,
} from "./sync.ts";

export const MLH_RECONNECT = "Reconnect MLH";
export const MLH_ALREADY_LINKED =
	"This MLH account is already connected to another registration.";
export const ORGANIZER_KEY = "config:mlh:organizerClerkID";

const PROVIDER = "custom_mymlh";
const SYNC_INTERVAL_MS = 60_000;

export type SyncResult =
	| "off"
	| "not-connected"
	| "throttled"
	| "synced"
	| "pending";

export function mlhEnabled(): boolean {
	return Boolean(env.MLH_EVENT_ID);
}

export async function getMlhLink(clerkID: string) {
	return db.query.mlhLinks.findFirst({
		where: eq(mlhLinks.clerkID, clerkID),
	});
}

/** Comes from Clerk, so it works while MLH is down. */
export async function getMlhAccountID(clerkID: string): Promise<string | null> {
	const user = await (await clerkClient()).users.getUser(clerkID);
	// An abandoned connect attempt leaves an unverified account behind.
	const account = user.externalAccounts.find(
		(a) =>
			(a.provider === PROVIDER || a.provider === `oauth_${PROVIDER}`) &&
			a.verification?.status === "verified",
	);
	return account?.externalId || null;
}

export async function getMlhAuth(clerkID: string): Promise<Auth> {
	let token: string | undefined;
	try {
		const { data } = await (
			await clerkClient()
		).users.getUserOauthAccessToken(clerkID, PROVIDER);
		token = data[0]?.token;
	} catch (error) {
		// Clerk answers 4xx when the account is gone or can't be refreshed.
		const status = (error as { status?: number }).status ?? 500;
		if (status >= 500 || status === 429)
			throw new MlhError("unavailable", "Clerk could not be reached");
	}
	if (!token) throw new MlhError("unauthorized", MLH_RECONNECT);
	return { baseUrl: env.MLH_API_URL, token };
}

export async function loadPrefill(
	clerkID: string,
): Promise<
	{ state: "ok"; prefill: Prefill } | { state: "reconnect" | "unavailable" }
> {
	try {
		const me = await getMe(await getMlhAuth(clerkID));
		return { state: "ok", prefill: buildPrefill(me) };
	} catch (error) {
		return {
			state: isUnauthorized(error) ? "reconnect" : "unavailable",
		};
	}
}

const isUnauthorized = (error: unknown) =>
	error instanceof MlhError && error.kind === "unauthorized";

/** Safe to store and show: never a query, token or profile. */
function describe(error: unknown): string {
	if (isUnauthorized(error)) return MLH_RECONNECT;
	if (error instanceof MlhError) return error.message;
	console.error("MLH sync failed:", (error as Error)?.name);
	return "HackKit could not save the sync";
}

async function setLastError(clerkID: string, lastError: string | null) {
	await db
		.update(mlhLinks)
		.set({ lastError })
		.where(eq(mlhLinks.clerkID, clerkID));
}

async function createLink(clerkID: string) {
	const mlhUserID = await getMlhAccountID(clerkID);
	if (!mlhUserID) return undefined;
	await db
		.insert(mlhLinks)
		.values({ clerkID, mlhUserID })
		.onConflictDoNothing();
	const link = await getMlhLink(clerkID);
	if (!link) console.error(MLH_ALREADY_LINKED);
	return link;
}

/**
 * Stores a status read from MLH and applies what changed. `readAt` is when the
 * read began: anything HackKit wrote since then is newer, so it wins.
 */
export async function applyStatus(
	clerkID: string,
	participation: { id: string; status: string },
	readAt: Date,
): Promise<void> {
	const link = await getMlhLink(clerkID);
	const user = await db.query.userCommonData.findFirst({
		columns: { checkinTimestamp: true },
		where: eq(userCommonData.clerkID, clerkID),
	});
	if (!link || !user || isStale(link.lastSyncedAt, readAt)) return;
	if (
		link.participationID === participation.id &&
		link.participationStatus === participation.status
	)
		return;

	const effects = statusEffects(
		link.participationStatus,
		participation.status,
		user.checkinTimestamp !== null,
	);
	const changes: Partial<typeof userCommonData.$inferInsert> = {};
	if (effects.clearRsvp) changes.isRSVPed = false;
	if (effects.setCheckin) changes.checkinTimestamp = new Date();
	if (effects.clearCheckin) changes.checkinTimestamp = null;

	// Both updates apply only if the link is still the one read above.
	const unchanged = and(
		eq(mlhLinks.clerkID, clerkID),
		or(isNull(mlhLinks.lastSyncedAt), lte(mlhLinks.lastSyncedAt, readAt)),
		link.participationStatus === null
			? isNull(mlhLinks.participationStatus)
			: eq(mlhLinks.participationStatus, link.participationStatus),
	);
	const updateLink = db
		.update(mlhLinks)
		.set({
			participationID: participation.id,
			participationStatus: participation.status,
		})
		.where(unchanged);
	if (!Object.keys(changes).length) {
		await updateLink;
		return;
	}
	await db.batch([
		db
			.update(userCommonData)
			.set(changes)
			.where(
				and(
					eq(userCommonData.clerkID, clerkID),
					exists(
						db
							.select({ clerkID: mlhLinks.clerkID })
							.from(mlhLinks)
							.where(unchanged),
					),
				),
			),
		updateLink,
	]);
}

async function syncProfile(
	clerkID: string,
	auth: Auth,
	me: MlhUser,
	readAt: Date,
	prefill?: Partial<Values>,
) {
	const mlh = readMlh(me);
	const user = await db.query.userCommonData.findFirst({
		where: eq(userCommonData.clerkID, clerkID),
		with: { hackerData: true },
	});
	const link = await getMlhLink(clerkID);
	// A newer sync has already handled this, and `me` may be out of date.
	if (!user || !link || isStale(link.lastSyncedAt, readAt)) return;

	const hackkit: Values = {
		firstName: user.firstName,
		lastName: user.lastName,
		pronouns: user.pronouns,
		countryOfResidence: user.countryOfResidence,
		gender: normalizeGender(user.gender),
		race: user.race,
		shirtSize: user.shirtSize,
		university: user.hackerData?.university ?? null,
		major: user.hackerData?.major ?? null,
	};
	const { pull, push, snapshot } = reconcile(
		hackkit,
		mlh,
		(link.profileSnapshot as Snapshot | null) ??
			initialSnapshot(hackkit, mlh, prefill),
	);

	// reconcile() only pulls values that HackKit can store. Each update also
	// checks the old value, so an edit saved since the read isn't overwritten.
	// The snapshot then shows it as a HackKit change, and the next sync sends it.
	const { university, major, ...common } = pull as Partial<
		Record<keyof Values, string>
	>;
	const updates = [];
	for (const [field, value] of Object.entries(common)) {
		const key = field as keyof typeof common;
		updates.push(
			db
				.update(userCommonData)
				.set({ [key]: value })
				.where(
					and(
						eq(userCommonData.clerkID, clerkID),
						eq(userCommonData[key], user[key]),
					),
				),
		);
	}
	if (university && user.hackerData)
		updates.push(
			db
				.update(userHackerData)
				.set({ university, schoolID: NOT_LOCAL_SCHOOL })
				.where(
					and(
						eq(userHackerData.clerkID, clerkID),
						eq(
							userHackerData.university,
							user.hackerData.university,
						),
					),
				),
		);
	if (major && user.hackerData)
		updates.push(
			db
				.update(userHackerData)
				.set({ major })
				.where(
					and(
						eq(userHackerData.clerkID, clerkID),
						eq(userHackerData.major, user.hackerData.major),
					),
				),
		);
	if (!isDeepStrictEqual(snapshot, link.profileSnapshot))
		await db.batch([
			db
				.update(mlhLinks)
				.set({ profileSnapshot: snapshot })
				.where(eq(mlhLinks.clerkID, clerkID)),
			...updates,
		]);
	if (!Object.keys(push).length) return;

	const updated = await updateMe(auth, me.id, buildMlhPatch(push, me));
	await db
		.update(mlhLinks)
		.set({
			profileSnapshot: afterPush(snapshot, push, readMlh(updated)),
		})
		.where(eq(mlhLinks.clerkID, clerkID));
}

/** The hacker connected another account, or MLH merged theirs. */
async function replaceAccount(clerkID: string, mlhUserID: string) {
	const taken = await db.query.mlhLinks.findFirst({
		where: eq(mlhLinks.mlhUserID, mlhUserID),
	});
	if (taken) throw new MlhError("refused", MLH_ALREADY_LINKED);
	await db
		.update(mlhLinks)
		.set({
			mlhUserID,
			participationID: null,
			participationStatus: null,
			profileSnapshot: null,
		})
		.where(eq(mlhLinks.clerkID, clerkID));
}

/**
 * Brings one hacker in step with MLH. Every page and action that needs a sync
 * calls this, so anything missed is picked up next time. Never throws.
 */
export async function syncUser(
	clerkID: string,
	options: {
		/** Skip the one-minute limit. */
		force?: boolean;
		/** The hacker asked to register, so a canceled one may be revived. */
		explicitRegister?: boolean;
		/** False syncs only registration and check-in. */
		profile?: boolean;
		/** What the registration form was filled with, to tell edits apart. */
		prefill?: Partial<Values>;
	} = {},
): Promise<SyncResult> {
	const eventID = env.MLH_EVENT_ID;
	if (!eventID) return "off";
	try {
		return await runSync(clerkID, eventID, options);
	} catch (error) {
		const lastError = describe(error);
		await setLastError(clerkID, lastError).catch(() => {});
		return "pending";
	}
}

async function runSync(
	clerkID: string,
	eventID: string,
	{
		force = false,
		explicitRegister = false,
		profile = true,
		prefill,
	}: NonNullable<Parameters<typeof syncUser>[1]>,
): Promise<SyncResult> {
	const registered = await db.query.userCommonData.findFirst({
		columns: { clerkID: true },
		where: eq(userCommonData.clerkID, clerkID),
	});
	if (!registered) return "not-connected";
	const link = (await getMlhLink(clerkID)) ?? (await createLink(clerkID));
	if (!link) return "not-connected";

	// Claimed even if the sync then fails, so retries rotate through people.
	const readAt = new Date();
	const claimed = await db
		.update(mlhLinks)
		.set({ lastSyncedAt: readAt })
		.where(
			and(
				eq(mlhLinks.clerkID, clerkID),
				// Someone back from reconnecting shouldn't have to wait.
				force || link.lastError === MLH_RECONNECT
					? undefined
					: or(
							isNull(mlhLinks.lastSyncedAt),
							lte(
								mlhLinks.lastSyncedAt,
								new Date(readAt.getTime() - SYNC_INTERVAL_MS),
							),
						),
			),
		)
		.returning({ clerkID: mlhLinks.clerkID });
	if (!claimed.length) return "throttled";

	const errors: unknown[] = [];
	try {
		const auth = await getMlhAuth(clerkID);
		let mlhUserID = link.mlhUserID;
		let me: MlhUser | undefined;
		if (profile) {
			me = await getMe(auth);
			if (me.id !== mlhUserID) {
				await replaceAccount(clerkID, me.id);
				mlhUserID = me.id;
			}
		}
		try {
			const found = await findParticipation(auth, mlhUserID, eventID);
			const participation =
				found && decideRegistration(found, explicitRegister) === "keep"
					? found
					: await register(auth, eventID);
			await applyStatus(clerkID, participation, readAt);
		} catch (error) {
			errors.push(error);
		}
		if (me) await syncProfile(clerkID, auth, me, readAt, prefill);
	} catch (error) {
		errors.push(error);
	}

	// Uses the organizer's token, so it can work when the hacker's doesn't.
	const current = await getMlhLink(clerkID);
	const user = await db.query.userCommonData.findFirst({
		columns: { checkinTimestamp: true },
		where: eq(userCommonData.clerkID, clerkID),
	});
	let checkInPending = false;
	if (
		current &&
		!needsRegistration(current) &&
		needsCheckIn(current, Boolean(user?.checkinTimestamp))
	)
		checkInPending = (await checkInOnMlh(clerkID)) === "pending";

	if (errors.length) {
		await setLastError(clerkID, describe(errors[0]));
		return "pending";
	}
	if (checkInPending) return "pending"; // checkInOnMlh recorded why
	await setLastError(clerkID, null);
	return "synced";
}

/**
 * Sends a check-in HackKit has already saved. Never throws, so the volunteer
 * can carry on whatever MLH says.
 */
export async function checkInOnMlh(
	clerkID: string,
): Promise<"off" | "not-connected" | "synced" | "pending" | "refused"> {
	if (!mlhEnabled()) return "off";
	let keepError: string | null = null;
	try {
		let link = await getMlhLink(clerkID);
		if (!link || needsRegistration(link)) {
			// Registers them, then checks them in by calling this again.
			const result = await syncUser(clerkID, {
				force: true,
				profile: false,
			});
			if (result === "not-connected") return result;
			if (result !== "synced") return "pending";
			link = await getMlhLink(clerkID);
		}
		if (!link?.participationID) return "pending";
		if (link.participationStatus === "checked_in") return "synced";
		if (!needsCheckIn(link, true)) return "refused";
		// The hacker still has to reconnect, whatever happens here.
		if (link.lastError === MLH_RECONNECT) keepError = MLH_RECONNECT;

		const organizer = await redisGet<string>(ORGANIZER_KEY);
		if (!organizer)
			throw new MlhError(
				"unavailable",
				"No syncing organizer is connected",
			);
		const { status } = await checkIn(
			await getMlhAuth(organizer),
			link.participationID,
		);
		await db
			.update(mlhLinks)
			.set({
				participationStatus: status,
				// Makes any roster read already under way stale.
				lastSyncedAt: new Date(),
				lastError: keepError,
			})
			.where(eq(mlhLinks.clerkID, clerkID));
		return "synced";
	} catch (error) {
		const lastError =
			keepError ??
			(isUnauthorized(error)
				? "The syncing organizer needs to reconnect MLH"
				: describe(error));
		await setLastError(clerkID, lastError).catch(() => {});
		return "pending";
	}
}
