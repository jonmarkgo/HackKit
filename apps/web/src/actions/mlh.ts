"use server";

import { revalidatePath } from "next/cache";
import { authenticatedAction } from "@/lib/safe-action";
import { getMlhLink, syncUser } from "@/lib/mlh/service";

/** Undoes a cancellation. A rejection is the organizers' call, so it stays. */
export const registerAgainOnMlh = authenticatedAction.action(
	async ({ ctx: { userId } }) => {
		const link = await getMlhLink(userId);
		if (link?.participationStatus !== "canceled") return { success: false };

		await syncUser(userId, { force: true, explicitRegister: true });
		revalidatePath("/dash");
		const status = (await getMlhLink(userId))?.participationStatus;
		return { success: status === "registered" || status === "checked_in" };
	},
);
