// Pure conversions between MLH's API values and HackKit's option lists.
// Relative .ts imports let `node --test` run this file without a build.
import {
	countries,
	dietaryRestrictionOptions,
	genderOptions,
	majorOptions,
	raceOptions,
	schoolOptions,
	shirtSizeOptions,
} from "config/constants.ts";

export const TWO_WAY_FIELDS = [
	"firstName",
	"lastName",
	"pronouns",
	"countryOfResidence",
	"gender",
	"race",
	"shirtSize",
] as const;
export const SYNC_FIELDS = [...TWO_WAY_FIELDS, "university", "major"] as const;

export type TwoWayField = (typeof TWO_WAY_FIELDS)[number];
export type SyncField = (typeof SYNC_FIELDS)[number];
export type Values = Record<SyncField, string | null>;

export type MlhUser = {
	id: string;
	first_name: string | null;
	last_name: string | null;
	email?: string | null;
	phone_number?: string | null;
	profile?: {
		country_of_residence?: string | null;
		race_or_ethnicity?: string | null;
		gender?: string | null;
		pronouns?: string | null;
		age?: number | null;
		dietary_preferences?: string | null;
		clothing_sizes?: {
			tshirt?: {
				preference?: string | null;
				unisex_size?: string | null;
				womens_size?: string | null;
			} | null;
		} | null;
	} | null;
	education?: {
		id: string;
		current: boolean;
		major: string | null;
		school_name: string | null;
	}[];
	social_profiles?: { network: string; username: string }[];
};

export type Prefill = Partial<{
	firstName: string;
	lastName: string;
	email: string;
	phoneNumber: string;
	age: number;
	pronouns: string;
	countryOfResidence: string;
	gender: string;
	race: string;
	shirtSize: string;
	university: string;
	major: string;
	GitHub: string;
	LinkedIn: string;
	dietRestrictions: string[];
}>;

const MLH_GENDERS: Record<(typeof genderOptions)[number], string> = {
	Male: "Man",
	Female: "Woman",
	"Non-binary": "Non-Binary",
	Other: "Other",
	"Prefer Not To Say": "Prefer Not to Answer",
};

const clean = (value: string | null | undefined) => value?.trim() || null;
const oneOf = (options: readonly string[], value: string) =>
	options.includes(value) ? value : null;
const upTo = (max: number, value: string) =>
	value.length <= max ? value : null;

/** Older settings saves stored MALE, NON-BINARY, PREFERNOTSAY and so on. */
export function normalizeGender(value: string): string {
	if (value === "PREFERNOTSAY") return "Prefer Not To Say";
	return (
		genderOptions.find((o) => o.toLowerCase() === value.toLowerCase()) ??
		value
	);
}

export function readMlh(me: MlhUser): Values {
	// Lowest id, so two current enrollments don't flip between reads.
	const school = me.education
		?.filter((e) => e.current)
		.sort((a, b) => (a.id < b.id ? -1 : 1))[0];
	return {
		firstName: clean(me.first_name),
		lastName: clean(me.last_name),
		pronouns: clean(me.profile?.pronouns),
		countryOfResidence: clean(me.profile?.country_of_residence),
		gender: clean(me.profile?.gender),
		race: clean(me.profile?.race_or_ethnicity),
		shirtSize: clean(me.profile?.clothing_sizes?.tshirt?.unisex_size),
		university: clean(school?.school_name),
		major: clean(school?.major),
	};
}

/** MLH's value as HackKit stores it, or null when there is no exact match. */
export function toHackkit(
	field: SyncField,
	mlhValue: string | null,
): string | null {
	const value = clean(mlhValue);
	if (!value) return null;
	switch (field) {
		case "firstName":
		case "lastName":
			return upTo(50, value);
		case "pronouns":
			return upTo(20, value);
		case "countryOfResidence":
			return countries.some((c) => c.code === value) ? value : null;
		case "gender": {
			const gender = value.toLowerCase();
			return (
				genderOptions.find(
					(o) =>
						MLH_GENDERS[o].toLowerCase() === gender ||
						o.toLowerCase() === gender,
				) ?? null
			);
		}
		case "race":
			return oneOf(raceOptions, value);
		case "shirtSize":
			return oneOf(shirtSizeOptions, value);
		case "university":
			return oneOf(schoolOptions, value);
		case "major":
			return oneOf(majorOptions, value);
	}
}

/** HackKit's value as MLH stores it, or null when it shouldn't be sent. */
export function toMlh(field: TwoWayField, value: string | null): string | null {
	const hackkit = clean(value);
	if (!hackkit) return null;
	if (field !== "gender") return toHackkit(field, hackkit);
	const gender = genderOptions.find((o) => o === normalizeGender(hackkit));
	return gender ? MLH_GENDERS[gender] : null;
}

const PROFILE_KEYS = {
	pronouns: "pronouns",
	countryOfResidence: "country_of_residence",
	gender: "gender",
	race: "race_or_ethnicity",
} as const;

/** `push` holds HackKit values. Fields left out stay as they are on MLH. */
export function buildMlhPatch(
	push: Partial<Record<TwoWayField, string>>,
	me: MlhUser,
): Record<string, unknown> {
	const body: Record<string, unknown> = {};
	const profile: Record<string, unknown> = {};
	if (push.firstName) body.first_name = push.firstName;
	if (push.lastName) body.last_name = push.lastName;
	for (const [field, key] of Object.entries(PROFILE_KEYS)) {
		const value = toMlh(
			field as TwoWayField,
			push[field as TwoWayField] ?? null,
		);
		if (value) profile[key] = value;
	}
	if (push.shirtSize) {
		// MLH replaces the whole entry, and needs a size for the chosen fit.
		const womens = me.profile?.clothing_sizes?.tshirt?.womens_size;
		const prefersWomens =
			me.profile?.clothing_sizes?.tshirt?.preference === "womens";
		profile.clothing_sizes = {
			tshirt: {
				preference: womens && prefersWomens ? "womens" : "unisex",
				unisex_size: push.shirtSize,
				...(womens ? { womens_size: womens } : {}),
			},
		};
	}
	if (Object.keys(profile).length) body.profile = profile;
	return body;
}

export function buildPrefill(me: MlhUser): Prefill {
	const prefill: Record<string, unknown> = {
		email: clean(me.email),
		phoneNumber: clean(me.phone_number),
		age: me.profile?.age,
		dietRestrictions: readDiet(me.profile?.dietary_preferences),
	};
	const mlh = readMlh(me);
	for (const field of SYNC_FIELDS)
		prefill[field] = toHackkit(field, mlh[field]);
	for (const [field, network] of [
		["GitHub", "github"],
		["LinkedIn", "linkedin"],
	])
		prefill[field] = clean(
			me.social_profiles?.find((s) => s.network === network)?.username,
		);
	return Object.fromEntries(
		Object.entries(prefill).filter(([, value]) => value),
	);
}

/** All or nothing: dropping an unrecognized part could hide an allergy. */
function readDiet(text: string | null | undefined): string[] | null {
	const parts = clean(text)
		?.split(",")
		.map((part) => part.trim());
	const known = parts?.map((part) =>
		dietaryRestrictionOptions.find(
			(o) => o.toLowerCase() === part.toLowerCase(),
		),
	);
	return known?.every((o) => o !== undefined) ? (known as string[]) : null;
}

const isEmpty = (value: unknown) =>
	!value && value !== false ? true : Array.isArray(value) && !value.length;

/** The fields of `values` that differ from what the form opened with. */
export function changedValues<T extends Record<string, unknown>>(
	values: T,
	opened: Record<string, unknown> = {},
): Partial<T> {
	return Object.fromEntries(
		Object.entries(values).filter(
			([key, value]) =>
				JSON.stringify(value) !== JSON.stringify(opened[key]),
		),
	) as Partial<T>;
}

/** Leaves out what's blank, or still as `oldPrefill` had it. */
export function mergeDraft<T extends Record<string, unknown>>(
	defaults: T,
	draft: Partial<T>,
	oldPrefill?: Record<string, unknown>,
): T {
	return {
		...defaults,
		...Object.fromEntries(
			Object.entries(changedValues(draft, oldPrefill)).filter(
				([, value]) => !isEmpty(value),
			),
		),
	};
}
