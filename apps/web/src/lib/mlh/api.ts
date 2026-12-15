// Calls to MLH's V4 API. Never log `auth` or a request body.
import type { MlhUser } from "./mapping.ts";

export type Auth = { baseUrl: string; token: string };
/** `event` is the event's ID. */
export type Participation = { id: string; status: string; event: string };
export type RosterRow = {
	id: string;
	status: string;
	first_name: string | null;
	last_name: string | null;
	email: string | null;
};

export type MlhErrorKind =
	| "unauthorized" // the person has to reconnect
	| "rate_limited"
	| "refused" // MLH understood and said no
	| "unavailable";

export class MlhError extends Error {
	kind: MlhErrorKind;
	constructor(kind: MlhErrorKind, message: string) {
		super(message);
		this.name = "MlhError";
		this.kind = kind;
	}
}

/** Starts every message about a call MLH turned down, including rate limits. */
export const MLH_REFUSED = "MLH refused: ";

const PAGE_SIZE = 250; // MLH's maximum
const ME = "expand[]=education&expand[]=social_profiles";

function kindOf(status: number): MlhErrorKind {
	if (status === 401) return "unauthorized";
	if (status === 429) return "rate_limited";
	return status < 500 ? "refused" : "unavailable";
}

async function request<T>(
	auth: Auth,
	method: "GET" | "POST" | "PATCH",
	path: string,
	body?: Record<string, unknown>,
): Promise<T> {
	let response: Response;
	let data: unknown;
	try {
		response = await fetch(`${auth.baseUrl}/v4${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${auth.token}`,
				Accept: "application/json",
				...(body ? { "Content-Type": "application/json" } : {}),
			},
			body: body && JSON.stringify(body),
			cache: "no-store",
			signal: AbortSignal.timeout(3000),
		});
		const text = await response.text();
		try {
			data = JSON.parse(text);
		} catch {
			data = undefined;
		}
	} catch {
		throw new MlhError("unavailable", "MLH could not be reached");
	}
	if (!response.ok) {
		const message = (data as { message?: unknown } | undefined)?.message;
		const kind = kindOf(response.status);
		throw new MlhError(
			kind,
			(kind === "refused" || kind === "rate_limited" ? MLH_REFUSED : "") +
				(typeof message === "string"
					? message
					: `MLH returned ${response.status}`),
		);
	}
	if (data === undefined)
		throw new MlhError("unavailable", "MLH sent an unreadable response");
	return data as T;
}

export const getMe = (auth: Auth) =>
	request<MlhUser>(auth, "GET", `/users/me?${ME}`);

export const updateMe = (
	auth: Auth,
	mlhUserID: string,
	body: Record<string, unknown>,
) => request<MlhUser>(auth, "PATCH", `/users/${mlhUserID}?${ME}`, body);

// ponytail: newest 250 only; page through if anyone attends more events.
export async function findParticipation(
	auth: Auth,
	mlhUserID: string,
	eventID: string,
): Promise<Participation | null> {
	const rows = await request<Participation[]>(
		auth,
		"GET",
		`/users/${mlhUserID}/participations?limit=${PAGE_SIZE}&order_by=created_at&direction=desc`,
	);
	return rows.find((row) => row.event === eventID) ?? null;
}

export const register = (auth: Auth, eventID: string) =>
	request<Participation>(auth, "POST", `/events/${eventID}/register`);

export const checkIn = (auth: Auth, participationID: string) =>
	request<{ id: string; status: string }>(
		auth,
		"POST",
		`/participations/${participationID}/check_in`,
	);

/** The whole roster, or only its first `limit` rows. */
export async function getRoster(
	auth: Auth,
	eventID: string,
	limit?: number,
): Promise<RosterRow[]> {
	const rows: RosterRow[] = [];
	for (let page = 1; ; page++) {
		const batch = await request<RosterRow[]>(
			auth,
			"GET",
			`/events/${eventID}/participations?limit=${limit ?? PAGE_SIZE}&page=${page}`,
		);
		rows.push(...batch);
		if (limit || batch.length < PAGE_SIZE) return rows;
	}
}
