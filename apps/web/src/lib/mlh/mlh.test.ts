// Run with `pnpm --filter web test`. Needs Node 22.18 or later.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildMlhPatch,
	buildPrefill,
	mergeDraft,
	normalizeGender,
	readMlh,
	toHackkit,
	toMlh,
	type MlhUser,
} from "./mapping.ts";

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
