"use server";
import { authenticatedAction } from "@/lib/safe-action";
import { db, eq, sql } from "db";
import { del } from "@/lib/utils/server/file-upload";
import z from "zod";
import { returnValidationErrors } from "next-safe-action";
import { hackerRegistrationFormValidator } from "@/validators/shared/registration";
import { mlhLinks, userCommonData, userHackerData } from "db/schema";
import { currentUser } from "@clerk/nextjs/server";
import c, { defaultRoleId } from "config";
import { DatabaseError } from "db/types";
import {
	UNIQUE_KEY_CONSTRAINT_VIOLATION_CODE,
	UNIQUE_KEY_MAPPER_DEFAULT_KEY,
} from "@/lib/constants";
import { SYNC_FIELDS, type SyncField } from "@/lib/mlh/mapping";
import {
	getMlhAccountID,
	MLH_ALREADY_LINKED,
	mlhEnabled,
	syncUser,
} from "@/lib/mlh/service";

const registerUserSchema = hackerRegistrationFormValidator.extend({
	// Extra prefill fields are dropped here. Only synced ones matter.
	mlhPrefill: z
		.object(
			Object.fromEntries(
				SYNC_FIELDS.map((field) => [
					field,
					z.string().max(255).optional(),
				]),
			) as Record<SyncField, z.ZodOptional<z.ZodString>>,
		)
		.optional(),
});

export const registerHacker = authenticatedAction
	.schema(registerUserSchema)
	.action(async ({ ctx: { userId }, parsedInput }) => {
		const {
			resume,
			hackerTag,
			email,
			university,
			major,
			schoolID,
			levelOfStudy,
			hackathonsAttended,
			softwareExperience,
			heardFrom,
			GitHub,
			LinkedIn,
			PersonalWebsite,
			hasAcceptedMLHCoC,
			hasSharedDataWithMLH,
			isEmailable,
			mlhPrefill,
			...userData
		} = parsedInput;

		const currUser = await currentUser();
		if (!currUser) {
			return returnValidationErrors(z.null(), {
				_errors: ["Unauthorized (No User ID)"],
			});
		}

		let mlhUserID: string | null = null;
		if (mlhEnabled()) {
			mlhUserID = await getMlhAccountID(userId);
			const taken =
				mlhUserID &&
				(await db.query.mlhLinks.findFirst({
					where: eq(mlhLinks.mlhUserID, mlhUserID),
				}));
			if (!mlhUserID || taken) {
				return {
					success: false,
					message: taken
						? MLH_ALREADY_LINKED
						: "Connect your MLH account before registering.",
				};
			}
		}

		const totalUserCount = await db
			.select({ count: sql<number>`count(*)`.mapWith(Number) })
			.from(userCommonData);

		try {
			await db.transaction(async (tx) => {
				await tx.insert(userCommonData).values({
					clerkID: userId,
					hackerTag: hackerTag.toLocaleLowerCase(),
					email,
					...userData,
					profilePhoto: currUser.imageUrl,
					skills: userData.skills.map((v) => v.text.toLowerCase()),
					isFullyRegistered: true,
					dietRestrictions: userData.dietRestrictions,
					role_id: defaultRoleId,
				});

				await tx.insert(userHackerData).values({
					clerkID: userId,
					university,
					major,
					schoolID,
					levelOfStudy,
					hackathonsAttended,
					softwareExperience,
					heardFrom,
					GitHub,
					LinkedIn,
					PersonalWebsite,
					resume,
					group:
						totalUserCount[0].count % Object.keys(c.groups).length,
					hasAcceptedMLHCoC,
					hasSharedDataWithMLH,
					isEmailable,
				});

				if (mlhUserID)
					await tx
						.insert(mlhLinks)
						.values({ clerkID: userId, mlhUserID });
			});
		} catch (e) {
			// Catch duplicates because they will be based off of the error code 23505
			if (resume != null && resume != c.noResumeProvidedURL) {
				console.log(resume);
				console.log("deleting resume");

				await del(resume);
			}
			if (
				e instanceof DatabaseError &&
				e.code === UNIQUE_KEY_CONSTRAINT_VIOLATION_CODE
			) {
				console.error(e);
				const constraintKeyIndex =
					e.constraint as keyof typeof c.db.uniqueKeyMapper;
				return {
					success: false,
					message:
						c.db.uniqueKeyMapper[
							constraintKeyIndex ?? UNIQUE_KEY_MAPPER_DEFAULT_KEY
						] ?? e.detail,
				};
			} else {
				throw e;
			}
		}

		// Saved either way. If MLH is down, the next sync registers them.
		await syncUser(userId, {
			force: true,
			explicitRegister: true,
			prefill: mlhPrefill,
		});

		return {
			success: true,
			message: "Registration created successfully",
		};
	});
