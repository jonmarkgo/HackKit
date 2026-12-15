// Run with `pnpm --filter web test`. Needs Node 22.18 or later.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { schoolOptions } from "config/constants.ts";
import { findParticipation, getMe, getRoster, MlhError } from "./api.ts";
import {
	buildMlhPatch,
	buildPrefill,
	changedValues,
	mergeDraft,
	normalizeGender,
	readMlh,
	toHackkit,
	toMlh,
	type MlhUser,
	type Values,
} from "./mapping.ts";
import {
	afterPush,
	decideRegistration,
	initialSnapshot,
	isMismatch,
	isStale,
	needsCheckIn,
	needsRegistration,
	reconcile,
	statusEffects,
} from "./sync.ts";

const me: MlhUser = {
	id: "4f6b1f0e-0000-4000-8000-000000000001",
	first_name: "Ada",
	last_name: "Lovelace",
	profile: { gender: "Woman", pronouns: "she/her" },
	education: [
		{
			id: "1",
			current: true,
			major: "Computer Science",
			school_name: "Auburn University",
		},
	],
};
const withShirt = (
	tshirt: NonNullable<
		NonNullable<MlhUser["profile"]>["clothing_sizes"]
	>["tshirt"],
): MlhUser => ({ ...me, profile: { clothing_sizes: { tshirt } } });
const withDiet = (dietary_preferences: string): MlhUser => ({
	...me,
	profile: { dietary_preferences },
});

test("gender maps both ways, including older MLH and HackKit values", () => {
	for (const [hackkit, mlh] of [
		["Male", "Man"],
		["Female", "Woman"],
		["Non-binary", "Non-Binary"],
		["Other", "Other"],
		["Prefer Not To Say", "Prefer Not to Answer"],
	]) {
		assert.equal(toMlh("gender", hackkit), mlh);
		assert.equal(toHackkit("gender", mlh), hackkit);
	}
	assert.equal(toHackkit("gender", "male"), "Male");
	assert.equal(toHackkit("gender", "genderfluid"), null);
	assert.equal(normalizeGender("PREFERNOTSAY"), "Prefer Not To Say");
	assert.equal(normalizeGender("NON-BINARY"), "Non-binary");
});
test("values without an exact equivalent become null", () => {
	assert.equal(toHackkit("shirtSize", "XS"), null);
	assert.equal(toHackkit("university", "Not A Listed School"), null);
	assert.equal(toHackkit("countryOfResidence", "ZZ"), null);
	assert.equal(toHackkit("pronouns", "x".repeat(21)), null);
	assert.equal(toHackkit("firstName", "x".repeat(51)), null);
	assert.equal(toMlh("race", "Asian (Other)"), null);
});
test("only a current enrollment supplies school and major", () => {
	const past = {
		...me,
		education: [
			{
				id: "1",
				current: false,
				major: "Computer Science",
				school_name: "Auburn University",
			},
		],
	};
	assert.equal(readMlh(past).university, null);
	assert.equal(readMlh(past).major, null);
});
test("a patch holds only pushed fields, in MLH's shape", () => {
	assert.deepEqual(
		buildMlhPatch({ firstName: "Grace", gender: "Female" }, me),
		{
			first_name: "Grace",
			profile: { gender: "Woman" },
		},
	);
});
test("a shirt push keeps fit and women's size", () => {
	const tshirt = { preference: "womens", unisex_size: "M", womens_size: "S" };
	assert.deepEqual(buildMlhPatch({ shirtSize: "L" }, withShirt(tshirt)), {
		profile: {
			clothing_sizes: { tshirt: { ...tshirt, unisex_size: "L" } },
		},
	});
});
test("women's fit without a women's size is pushed as unisex", () => {
	assert.deepEqual(
		buildMlhPatch({ shirtSize: "L" }, withShirt({ preference: "womens" })),
		{
			profile: {
				clothing_sizes: {
					tshirt: { preference: "unisex", unisex_size: "L" },
				},
			},
		},
	);
});
test("dietary needs prefill only when every part is recognized", () => {
	assert.deepEqual(buildPrefill(withDiet("vegan, Halal")).dietRestrictions, [
		"Vegan",
		"Halal",
	]);
	assert.equal(
		buildPrefill(withDiet("Vegan, peanut allergy")).dietRestrictions,
		undefined,
	);
});
test("a draft wins unless its field is empty", () => {
	assert.deepEqual(
		mergeDraft(
			{ firstName: "Ada", age: 20, bio: "", dietRestrictions: ["Vegan"] },
			{ firstName: "", age: 0, bio: "hi", dietRestrictions: [] },
		),
		{ firstName: "Ada", age: 20, bio: "hi", dietRestrictions: ["Vegan"] },
	);
});

test("a draft's untouched prefill gives way to MLH's newer value", () => {
	assert.deepEqual(
		mergeDraft(
			{ firstName: "Ada", lastName: "New", dietRestrictions: ["Vegan"] },
			{
				firstName: "Adda",
				lastName: "Typed",
				dietRestrictions: ["Halal"],
			},
			{ firstName: "Adda", lastName: "Old", dietRestrictions: ["Halal"] },
		),
		{ firstName: "Ada", lastName: "Typed", dietRestrictions: ["Vegan"] },
	);
});
test("settings send only what changed", () => {
	assert.deepEqual(
		changedValues(
			{ bio: "new", pronouns: "she", skills: ["a"], note: "" },
			{ bio: "old", pronouns: "she", skills: ["a"], note: "x" },
		),
		{ bio: "new", note: "" },
	);
});

const hk: Values = {
	firstName: "Ada",
	lastName: "Lovelace",
	pronouns: "she/her",
	countryOfResidence: "US",
	gender: "Female",
	race: "White",
	shirtSize: "M",
	university: "Other",
	major: "Computer Science",
};
const mlh: Values = { ...hk, gender: "Woman" };
const base = initialSnapshot(hk, mlh);

test("MLH's change is pulled, even when both sides changed", () => {
	const r = reconcile(
		{ ...hk, firstName: "Mine" },
		{ ...mlh, firstName: "Theirs" },
		base,
	);
	assert.deepEqual(r.pull, { firstName: "Theirs" });
	assert.deepEqual(r.push, {});
});
test("a HackKit change is pushed, and retried until it succeeds", () => {
	const changed = { ...hk, gender: "Other" };
	const first = reconcile(changed, mlh, base);
	assert.deepEqual(first.push, { gender: "Other" });
	assert.deepEqual(reconcile(changed, mlh, first.snapshot).push, {
		gender: "Other",
	});
	const mlhAfter = { ...mlh, gender: "Other" };
	const done = afterPush(first.snapshot, first.push, mlhAfter);
	assert.deepEqual(reconcile(changed, mlhAfter, done).push, {});
});
test("blank or unmappable MLH values never overwrite HackKit", () => {
	for (const shirtSize of [null, "XS"]) {
		const r = reconcile(hk, { ...mlh, shirtSize }, base);
		assert.deepEqual([r.pull, r.push], [{}, {}]);
	}
});
test("an unmappable MLH value stays until the hacker edits that field", () => {
	const xs = { ...mlh, shirtSize: "XS" };
	const start = initialSnapshot(hk, xs, {});
	assert.deepEqual(reconcile(hk, xs, start).push, {});
	assert.deepEqual(reconcile({ ...hk, shirtSize: "L" }, xs, start).push, {
		shirtSize: "L",
	});
});
test("registering pushes only edited and blank fields", () => {
	const m = { ...mlh, pronouns: null };
	const h = { ...hk, firstName: "Edited" };
	assert.deepEqual(reconcile(h, m, initialSnapshot(h, m, hk)).push, {
		firstName: "Edited",
		pronouns: h.pronouns,
	});
});
test("registering keeps what changed on MLH after the form was filled in", () => {
	const m = { ...mlh, firstName: "Fixed" };
	const r = reconcile(hk, m, initialSnapshot(hk, m, hk));
	assert.deepEqual(r.push, {});
	assert.deepEqual(r.pull, { firstName: "Fixed" });
});
test("connecting later fills blanks and leaves differences alone", () => {
	const m = { ...mlh, firstName: "Different", pronouns: null };
	const r = reconcile(hk, m, initialSnapshot(hk, m));
	assert.deepEqual(r.pull, {});
	assert.deepEqual(r.push, { pronouns: hk.pronouns });
});
test("school and major are pulled only when MLH changes, and never pushed", () => {
	const mine = { ...hk, major: "Accounting" };
	assert.deepEqual(reconcile(mine, mlh, base).push, {});
	assert.deepEqual(reconcile(mine, mlh, base).pull, {});
	assert.deepEqual(
		reconcile(hk, { ...mlh, university: "Auburn University" }, base).pull,
		{ university: "Auburn University" },
	);
});
test("the local university is never pulled", () => {
	assert.deepEqual(
		reconcile(hk, { ...mlh, university: schoolOptions[0] }, base).pull,
		{},
	);
});
test("automatic attempts never re-register canceled or rejected people", () => {
	assert.equal(decideRegistration(null, false), "register");
	assert.equal(decideRegistration({ status: "invited" }, false), "register");
	assert.equal(decideRegistration({ status: "canceled" }, false), "keep");
	assert.equal(decideRegistration({ status: "canceled" }, true), "register");
	assert.equal(decideRegistration({ status: "rejected" }, true), "keep");
	assert.equal(decideRegistration({ status: "registered" }, true), "keep");
});
test("status changes act once", () => {
	const none = { clearRsvp: false, setCheckin: false, clearCheckin: false };
	assert.deepEqual(statusEffects("registered", "canceled", false), {
		...none,
		clearRsvp: true,
	});
	assert.deepEqual(statusEffects("canceled", "canceled", false), none);
	assert.deepEqual(statusEffects("registered", "checked_in", false), {
		...none,
		setCheckin: true,
	});
	assert.deepEqual(statusEffects("checked_in", "registered", true), {
		...none,
		clearCheckin: true,
	});
	// A scan that hasn't reached MLH yet is not an undo.
	assert.deepEqual(statusEffects("registered", "registered", true), none);
});
test("a read that began before the last write is stale", () => {
	assert.equal(isStale(new Date(2000), new Date(1000)), true);
	assert.equal(isStale(new Date(1000), new Date(1000)), false);
	assert.equal(isStale(null, new Date(1000)), false);
});
test("pending work is read from the row", () => {
	const link = (participationStatus: string | null) => ({
		participationID: participationStatus && "p1",
		participationStatus,
	});
	assert.equal(needsRegistration(link(null)), true);
	assert.equal(needsRegistration(link("invited")), true);
	assert.equal(needsRegistration(link("canceled")), false);
	assert.equal(needsCheckIn(link("registered"), true), true);
	for (const s of ["checked_in", "canceled", "rejected"])
		assert.equal(needsCheckIn(link(s), true), false);
	assert.equal(isMismatch(link("canceled"), true), true);
	assert.equal(isMismatch(link("registered"), true), false);
});

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});
const stubFetch = (reply: () => Response) => {
	globalThis.fetch = async () => reply();
};
const auth = { baseUrl: "https://mlh.test", token: "secret" };

test("failures are sorted by what can be done about them", async () => {
	for (const [status, kind] of [
		[401, "unauthorized"],
		[429, "rate_limited"],
		[403, "refused"],
		[422, "refused"],
		[503, "unavailable"],
	] as const) {
		stubFetch(
			() => new Response(JSON.stringify({ message: "no" }), { status }),
		);
		await assert.rejects(
			getMe(auth),
			(e) => e instanceof MlhError && e.kind === kind,
		);
	}
});
test("HTML, network errors and timeouts count as unavailable", async () => {
	for (const reply of [
		() => new Response("<html>", { status: 200 }),
		() => {
			throw new TypeError("fetch failed");
		},
		() => {
			throw new DOMException("timed out", "TimeoutError");
		},
	]) {
		stubFetch(reply);
		await assert.rejects(
			getMe(auth),
			(e) => e instanceof MlhError && e.kind === "unavailable",
		);
	}
});
test("the participation for this event is picked out", async () => {
	stubFetch(() =>
		Response.json([
			{ id: "a", status: "registered", event: "other" },
			{ id: "b", status: "canceled", event: "ev" },
		]),
	);
	assert.equal((await findParticipation(auth, "u", "ev"))?.id, "b");
	assert.equal(await findParticipation(auth, "u", "none"), null);
});
test("the roster is read to its last page", async () => {
	const row = {
		id: "p",
		status: "registered",
		first_name: null,
		last_name: null,
		email: null,
	};
	const pages = [Array(250).fill(row), [row]];
	stubFetch(() => Response.json(pages.shift()));
	assert.equal((await getRoster(auth, "ev")).length, 251);
});
